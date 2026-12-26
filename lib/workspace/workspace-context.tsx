"use client";

import { useAuth } from "@clerk/nextjs";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { BridgeSession } from "@/lib/bridge/coordinator";
import type { EditorChange, EditorHandle } from "@/lib/editor/handle";
import { liveBridge } from "@/lib/editor/load";
import { snapshotText } from "@/lib/editor/text-snapshot";
import type { DraftConflict } from "@/lib/history/draft-lineage";
import { getDeviceOrigin } from "@/lib/history/origin";
import {
	type BlockedWrite,
	type DocumentHistory,
	type HistoryController,
	useDocumentHistory,
} from "@/lib/history/use-document-history";
import { useHistoryFailure } from "@/lib/history/use-history-nodes";
import { isRefusal } from "@/lib/live-query/reask";
import { type LiveQuery, useLiveQuery } from "@/lib/live-query/use-live-query";
import { useLazyModule } from "@/lib/loading/lazy-module";
import {
	type OpenedSuggestions,
	openSuggestions,
	recoverSuggestions,
	suggestionScope,
} from "@/lib/review/suggestion-drafts";
import { useAccessQuery } from "@/lib/review/use-access-query";
import { useReviewerHistory } from "@/lib/review/use-reviewer-history";
import { newProjectionId, type ProjectionKind } from "@/lib/sync/draft-buffer";
import { readTextFacts } from "@/lib/sync/text-facts";
import { type SyncStatus, useDocumentSync } from "@/lib/sync/use-document-sync";
import { toast } from "@/lib/ui/toast";
import { DocumentModelRegistry } from "./document-registry";
import { withoutLostDocuments } from "./operations";
import { openDocumentIdsFromTree } from "./queries";
import type { WorkspaceState } from "./types";
import {
	createWorkspaceActions,
	getActiveLeaf,
	useWorkspacePersistence,
	type WorkspaceActions,
} from "./use-workspace-persistence";

type GranteeRole = "commenter" | "suggester";
type PaneChange = EditorChange & { handle?: EditorHandle | null };

export type DocumentSyncState = {
	wordCount: number;
	syncStatus: SyncStatus;
	/** Unsent text that the server had passed, until the writer dismisses it. */
	draftConflict: DraftConflict | null;
	dismissDraftConflict: () => void;
	/** Null until the history hook has decided what this document shows. */
	markdown: string | null;
	/**
	 * The text to show, read only, while `markdown` is null (ADR-44). Null when
	 * the history could still choose another text.
	 */
	openingMarkdown: string | null;
	/**
	 * Identifies the current publication, scoped to the host instance and the
	 * document. Panes key their mode snapshot on it.
	 */
	projectionGeneration: string;
	/** Work the server has not confirmed yet — queued or in flight. */
	hasPendingWrites: boolean;
	/** The write the queue is stuck on, refused or unclassified. */
	blockedWrite: BlockedWrite | null;
	/** Send the stuck write again, unchanged. Non-destructive. */
	retryBlockedWrite: () => void;
	/** Discard the stuck write and everything behind it, keeping the text. */
	resolveBlockedWrite: () => void;
	handleEditorChange: (change?: PaneChange) => void;
	flushMarkdown: () => Promise<void>;
	recordHistory: (opts?: { structural?: boolean }) => void;
	flushHistory: HistoryController["flush"];
	hasUnstoredWork: () => boolean;
	/** Set when the document could not be opened, until the writer tries again. */
	retryOpen: (() => void) | null;
	/** Someone else's document whose text is on screen; null for the writer's own. */
	share: { title: string; hasEnded: boolean } | null;
};

type WorkspaceContextValue = {
	workspace: WorkspaceState | null;
	actions: WorkspaceActions;
	registry: DocumentModelRegistry;
	loading: boolean;
	documentSwitcherOpen: boolean;
	setDocumentSwitcherOpen: (open: boolean) => void;
	getDocumentSync: (documentId: Id<"documents">) => DocumentSyncState | null;
	getDocumentHistory: (documentId: Id<"documents">) => HistoryController | null;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function useWorkspace() {
	const ctx = useContext(WorkspaceContext);
	if (!ctx)
		throw new Error("useWorkspace must be used within WorkspaceProvider");
	return ctx;
}

export function useDocumentSyncFor(documentId: Id<"documents"> | null) {
	const { getDocumentSync } = useWorkspace();
	if (!documentId) return null;
	return getDocumentSync(documentId);
}

export function useDocumentHistoryFor(documentId: Id<"documents"> | null) {
	const { getDocumentHistory } = useWorkspace();
	if (!documentId) return null;
	return getDocumentHistory(documentId);
}

type SyncHostProps = {
	documentId: Id<"documents">;
	activePaneId: string;
	registry: DocumentModelRegistry;
	isOnlyDocument: boolean;
	onSyncUpdate: (documentId: Id<"documents">, state: DocumentSyncState) => void;
	onHistoryUpdate: (
		documentId: Id<"documents">,
		controller: HistoryController,
	) => void;
};

/**
 * Per-document sync/history host dispatcher (plan 010 Phase C). The OWNER sync
 * path (`OwnerSyncHost`) writes `documents.markdown` + advances
 * `documents.currentNodeId`. A GRANTEE on a doc shared WITH them must do NEITHER
 * — so for any non-owner grantee we mount `ReviewerSyncHost` INSTEAD (a full
 * replacement, never both): it seeds the editor from the owner's current
 * materialized markdown and, for a `suggester`, routes edits to the reviewer's
 * shadow branch via `review.reviewerAppend`. It NEVER reaches the owner-only sync
 * mutations. A `commenter` gets the same read-only seed (so comments anchor
 * against the live text) but no editing write path at all — its edits are
 * dropped, not appended.
 *
 * The branch decision keys on `review.documentShareState`: a non-null `role`
 * other than "owner" means the caller opened a shared-with-me doc. It stays that
 * way when the share ends, so the reviewer's text stays on screen. When the
 * role could not be read, the list of shared documents gives it. Failing that,
 * `documents.get` opens the text for its owner and for nobody else.
 */
function DocumentSyncHost({
	listedRole,
	...props
}: SyncHostProps & { listedRole: GranteeRole | undefined }) {
	const access = useLiveQuery(api.review.documentShareState, {
		documentId: props.documentId,
	});
	const { data: shareState } = access;
	const isUnread = shareState === undefined && access.error !== null;

	const [grantedRole, setGrantedRole] = useState<GranteeRole | null>(null);
	const [openedAs, setOpenedAs] = useState<GranteeRole | null>(null);
	const role = isUnread ? listedRole : shareState?.role;
	if (role && role !== "owner") {
		if (role !== grantedRole) setGrantedRole(role);
		if (role !== openedAs && openedAs !== "suggester") setOpenedAs(role);
	}

	if (grantedRole) {
		return (
			<ReviewerSyncHost
				key={openedAs}
				{...props}
				canSuggest={grantedRole === "suggester"}
				hasEnded={shareState === null}
			/>
		);
	}
	// Loading: render nothing rather than briefly mounting the owner path for a
	// doc that may turn out to be shared-with-me (which would risk an owner write).
	if (shareState === undefined && !isUnread) return null;
	return <OwnerSyncHost {...props} unreadAccess={isUnread ? access : null} />;
}

function deriveTitle(markdown: string): string {
	return readTextFacts(markdown).title;
}

function OwnerSyncHost({
	documentId,
	activePaneId,
	registry,
	isOnlyDocument,
	onSyncUpdate,
	onHistoryUpdate,
	unreadAccess,
}: SyncHostProps & { unreadAccess: LiveQuery<unknown> | null }) {
	const row = useLiveQuery(api.documents.get, { documentId });
	const { data: document } = row;
	const historyRead = useHistoryFailure(documentId);
	const [isAlone, setIsAlone] = useState(isOnlyDocument);
	if (isAlone && !isOnlyDocument) setIsAlone(false);
	const [editorReady, setEditorReady] = useState(false);

	const getEditorHandle = useCallback(
		() => registry.getPrimaryHandle(documentId, activePaneId),
		[registry, documentId, activePaneId],
	);

	const enabled = editorReady && document !== undefined && document !== null;

	// The two hooks are mutually dependent: sync needs history's head and its
	// projection, history needs to tell sync when a projection has landed. The
	// sync hook is declared first, so its side of the contract goes through a ref
	// this render keeps current. Every getter reads a ref INSIDE the history hook
	// that advances synchronously on commit/navigate, so a mode switch that
	// flushes history and markdown in one tick sees the new head (R5).
	const historyApiRef = useRef<DocumentHistory | null>(null);
	const getCurrentHeadNodeId = useCallback(
		() => historyApiRef.current?.getHeadNodeId() ?? null,
		[],
	);
	const getDraftLineage = useCallback(
		() => historyApiRef.current?.getDraftLineage() ?? null,
		[],
	);
	const getHasPendingDraft = useCallback(
		() => historyApiRef.current?.hasPendingDraft() ?? false,
		[],
	);
	const getIsCommitted = useCallback(
		(markdown: string) => historyApiRef.current?.isCommitted(markdown) ?? false,
		[],
	);
	const reconcileRemote = useCallback(
		() => historyApiRef.current?.reconcileRemote() ?? false,
		[],
	);

	const sync = useDocumentSync({
		documentId,
		getEditorHandle,
		serverMarkdown: document?.markdown,
		serverUpdatedAt: document?.updatedAt,
		enabled,
		deriveTitle,
		isManualTitle: document?.titleMode !== "derived",
		getCurrentHeadNodeId,
		getDraftLineage,
		getHasPendingDraft,
		getIsCommitted,
		reconcileRemote,
	});

	// V2: what the panes render. NOT documents.markdown — that value has no
	// provenance, so a preview pane would show a legacy body and a switch to raw
	// would flush it back under the current head, stamping it. Null until the
	// history hook has made its first decision; panes treat that as loading.
	const [projectedMarkdown, setProjectedMarkdown] = useState<string | null>(
		null,
	);
	// Every publication supersedes the last. Panes key their mode-switch
	// snapshot on this rather than on the text, because an undo can republish
	// markdown a superseded snapshot was keyed on.
	//
	// It is a STRING scoped to this host instance and this document, not a bare
	// counter: a counter restarts at 0 for every host and every document, so a
	// snapshot taken in document A — or by a host that has since remounted —
	// matched document B's first publication and flushed A's text under B.
	const hostInstanceIdRef = useRef<string>("");
	if (hostInstanceIdRef.current === "") {
		hostInstanceIdRef.current = crypto.randomUUID();
	}
	const projectionCountRef = useRef(0);
	const [projectionGeneration, setProjectionGeneration] = useState(
		() => `${hostInstanceIdRef.current}:${documentId}:0`,
	);
	const acceptRemoteProjection = sync.acceptRemoteProjection;
	const adoptRecoveredDraft = sync.adoptRecoveredDraft;
	const markLocalProjectionPending = sync.markLocalProjectionPending;
	const settleLocalProjection = sync.settleLocalProjection;
	const onProjection = useCallback(
		(projection: {
			markdown: string;
			serverUpdatedAt: number;
			source: "server" | "recovered-draft" | "local";
			projectionId?: string;
			kind?: ProjectionKind;
			pointerNodeId?: string;
			resolvedProjectionId?: string;
			serverMarkdown?: string;
		}) => {
			// Publish first: this is how the text reaches a preview-only pane, and
			// nothing may be treated as accepted before it has.
			setProjectedMarkdown(projection.markdown);
			projectionCountRef.current += 1;
			setProjectionGeneration(
				`${hostInstanceIdRef.current}:${documentId}:${projectionCountRef.current}`,
			);
			if (projection.serverMarkdown !== undefined) {
				acceptRemoteProjection(
					projection.serverMarkdown,
					projection.serverUpdatedAt,
				);
			}
			if (projection.source === "server") {
				acceptRemoteProjection(
					projection.markdown,
					projection.serverUpdatedAt,
					projection.resolvedProjectionId,
				);
			} else if (projection.source === "recovered-draft") {
				adoptRecoveredDraft(
					projection.markdown,
					projection.projectionId ?? newProjectionId(),
				);
			} else {
				// A programmatic seed (AI accept, version restore) never reaches
				// handleEditorChange, and a pointer move changes no text at all, so
				// nothing else would mark either dirty. They stay unsaved — and
				// recoverable — until the server acknowledges them.
				markLocalProjectionPending(
					projection.markdown,
					projection.projectionId ?? crypto.randomUUID(),
					projection.kind ?? "draft",
					projection.pointerNodeId,
				);
			}
		},
		[
			acceptRemoteProjection,
			adoptRecoveredDraft,
			documentId,
			markLocalProjectionPending,
		],
	);

	const history = useDocumentHistory({
		documentId,
		getEditorHandle,
		serverCurrentNodeId: document?.currentNodeId,
		serverMarkdown: document?.markdown,
		serverUpdatedAt: document?.updatedAt,
		serverPointerRevision: document?.pointerRevision,
		serverMarkdownHeadNodeId: document?.markdownHeadNodeId,
		getBaselineUpdatedAt: sync.getBaselineUpdatedAt,
		enabled,
		origin: getDeviceOrigin(),
		deriveTitle,
		onProjection,
		onProjectionSettled: settleLocalProjection,
		getPendingProjectionId: sync.getPendingProjectionId,
		getIsBackedUp: sync.getIsBackedUp,
		recoveryReady: sync.recoveryReady,
		getRecoveredDraft: sync.getRecoveredDraft,
		getKeptDrafts: sync.getKeptDrafts,
		keepRecoveredDraft: sync.keepRecoveredDraft,
		onKeptDraftSettled: sync.settleKeptDraft,
		onDraftConflict: sync.reportDraftConflict,
	});
	historyApiRef.current = history;

	// R1: autosave holds the draft while the head is unknown. Flush once history
	// hydrates and the compare-and-set can actually be satisfied.
	const headKnown = history.currentNodeId !== null;
	const flushSync = sync.flushSync;
	useEffect(() => {
		if (!headKnown) return;
		void flushSync();
	}, [headKnown, flushSync]);

	// One change handler feeds both the autosave and the undo-tree grouping.
	const syncChange = sync.handleEditorChange;
	const recordHistory = history.recordChange;
	const handleEditorChange = useCallback(
		(change?: PaneChange) => {
			const handle = change?.handle ?? getEditorHandle();
			if (!handle) return;
			const text = snapshotText(handle);
			syncChange(text);
			recordHistory({ text, structural: change?.structural });
		},
		[getEditorHandle, syncChange, recordHistory],
	);

	useEffect(() => {
		if (document) {
			const t = setTimeout(() => setEditorReady(true), 50);
			return () => clearTimeout(t);
		}
		setEditorReady(false);
	}, [document]);

	const openingRef = useRef<string | null>(null);
	if (!document) openingRef.current = null;
	else if (
		document.markdownHeadNodeId === document.currentNodeId &&
		sync.recoveryReady &&
		sync.getRecoveredDraft() === null
	)
		openingRef.current = document.markdown;
	const openingMarkdown =
		projectedMarkdown === null ? openingRef.current : null;

	const isUnowned = document === null && unreadAccess !== null;
	const failedRead =
		document === undefined
			? row
			: projectedMarkdown !== null
				? null
				: isUnowned
					? unreadAccess
					: historyRead;
	const openFailure = failedRead?.isStuck ? failedRead : null;
	const hasNothingToShow = isAlone && openingMarkdown === null;
	if (
		openFailure?.error &&
		(hasNothingToShow || isRefusal(openFailure.error))
	) {
		throw openFailure.error;
	}
	const retryOpen = openFailure?.retry ?? history.retryOpen;

	// Keep the latest sync bundle (including fresh function refs) in a ref so we
	// can push it up without depending on the unstable `sync` object identity.
	const stateRef = useRef<DocumentSyncState | null>(null);
	stateRef.current = {
		wordCount: sync.wordCount,
		syncStatus: sync.syncStatus,
		draftConflict: sync.draftConflict,
		dismissDraftConflict: sync.dismissDraftConflict,
		markdown: projectedMarkdown,
		openingMarkdown,
		projectionGeneration,
		hasPendingWrites: history.hasPendingWrites,
		blockedWrite: history.blockedWrite,
		retryBlockedWrite: history.retryBlockedWrite,
		resolveBlockedWrite: history.resolveBlockedWrite,
		handleEditorChange,
		flushMarkdown: sync.flushMarkdown,
		recordHistory: history.recordChange,
		flushHistory: history.flush,
		hasUnstoredWork: sync.hasUnstoredWork,
		retryOpen,
		share: null,
	};

	const historyRef = useRef<HistoryController>(history);
	historyRef.current = history;

	// Only re-run when display-relevant primitives change — never on every
	// render — so we don't trigger an infinite update loop in the provider.
	// biome-ignore lint/correctness/useExhaustiveDependencies: primitives are intentional change triggers; the body reads the live stateRef
	useEffect(() => {
		if (stateRef.current) onSyncUpdate(documentId, stateRef.current);
	}, [
		documentId,
		sync.wordCount,
		sync.syncStatus,
		sync.draftConflict,
		history.hasPendingWrites,
		history.blockedWrite,
		retryOpen,
		// The PROJECTION, not documents.markdown: a change that only moves what
		// the panes should render — an undo, a branch switch, a remote projection
		// at the same word count — never touched the raw field, so it never
		// reached the store and a preview pane stayed on the previous node.
		projectedMarkdown,
		openingMarkdown,
		projectionGeneration,
		onSyncUpdate,
	]);

	// Push the history controller whenever the tree shape, the pointer or the
	// pending writes change, so the visualizer/version panel, the undo/redo chords
	// and Assist see live state.
	// biome-ignore lint/correctness/useExhaustiveDependencies: pointer, node count and pending writes are the relevant triggers
	useEffect(() => {
		onHistoryUpdate(documentId, historyRef.current);
	}, [
		documentId,
		history.currentNodeId,
		history.nodes.length,
		history.hasPendingWrites,
		onHistoryUpdate,
	]);

	return null;
}

type OpenedText = OpenedSuggestions & { title: string };

/**
 * Reviewer-mode sync/history host (plan 010 Phase C). Mounted INSTEAD of
 * `OwnerSyncHost` for a doc shared-with-me (any non-owner grantee). It
 * deliberately does NOT run `useDocumentSync` (the owner autosave) nor the owner
 * `useDocumentHistory` (which advances the owner pointer). Instead it seeds the
 * editor once from `review.getReviewerDocument` (for a `suggester`, that includes
 * their own open suggestions, and text on this device that was not sent) and —
 * for a `suggester` only —
 * routes edits to the reviewer's shadow branch via `useReviewerHistory` →
 * `review.reviewerAppend`. A `commenter` gets the same read-only seed (so
 * comments anchor against the live text) but its edits are dropped.
 *
 * This is the UI-side isolation boundary: the owner's `documents` row is never
 * written by a grantee's keystrokes. The `DocumentSyncState` it publishes carries
 * the save state of the suggestions and a no-op `flushMarkdown`.
 */
function ReviewerSyncHost({
	documentId,
	activePaneId,
	registry,
	onSyncUpdate,
	onHistoryUpdate,
	canSuggest,
	hasEnded,
}: SyncHostProps & { canSuggest: boolean; hasEnded: boolean }) {
	const { userId } = useAuth();
	const [reviewerUserId, setReviewerUserId] = useState(userId);
	if (!reviewerUserId && userId) setReviewerUserId(userId);
	const [opened, setOpened] = useState<OpenedText | null>(null);
	const [draftConflict, setDraftConflict] = useState<DraftConflict | null>(
		null,
	);
	const {
		data: live,
		error,
		retry: retryOpen,
	} = useAccessQuery(
		api.review.getReviewerDocument,
		opened ? "skip" : { documentId },
	);
	const hasFailed = !opened && !live && error !== null;
	const [hostId] = useState(newProjectionId);
	useEffect(() => {
		if (opened || !live) return;
		const { title, markdown, baseNodeId, suggestions } = live;
		const server = suggestions ?? {
			markdown,
			baseNodeId,
			baseMarkdown: markdown,
		};
		if (!canSuggest) {
			setOpened({ title, ...openSuggestions(server, []) });
			return;
		}
		if (!reviewerUserId) return;
		return recoverSuggestions(
			suggestionScope(reviewerUserId, documentId),
			(drafts) => {
				const text = openSuggestions(server, drafts);
				setOpened({ title, ...text });
				if (text.coversSavedText) setDraftConflict({ kind: "restored" });
			},
		);
	}, [opened, live, canSuggest, reviewerUserId, documentId]);
	const seededRef = useRef(false);

	const getEditorHandle = useCallback(
		() => registry.getPrimaryHandle(documentId, activePaneId),
		[registry, documentId, activePaneId],
	);

	const history = useReviewerHistory({
		documentId,
		reviewerUserId: reviewerUserId ?? "",
		getEditorHandle,
		seedMarkdown: opened?.markdown,
		startedFrom: opened?.startedFrom,
		unsentMarkdown: opened?.unsentMarkdown,
		takenDraftIds: opened?.takenIds,
		baseNodeId: opened?.baseNodeId,
		baseMarkdown: opened?.baseMarkdown,
		enabled: opened !== null,
		canSuggest,
	});
	const markdown = history.markdown;
	const title = opened?.title ?? null;
	const wordCount = markdown?.trim() ? markdown.trim().split(/\s+/).length : 0;

	// Seed the reviewer editor ONCE from the text the document opened with.
	// The editor then owns live state — it is NEVER re-bound to this reactive query
	// (re-seeding would clobber the reviewer's in-progress branch). Retry until the
	// editor handle is mounted.
	useEffect(() => {
		if (seededRef.current || !opened) return;
		const trySeed = (): boolean => {
			const handle = getEditorHandle();
			if (!handle) return false;
			handle.seed(opened.unsentMarkdown ?? opened.markdown, {
				programmatic: true,
			});
			seededRef.current = true;
			return true;
		};
		if (trySeed()) return;
		const interval = window.setInterval(() => {
			if (trySeed()) window.clearInterval(interval);
		}, 50);
		return () => window.clearInterval(interval);
	}, [getEditorHandle, opened]);

	// Only a `suggester` records edits onto a branch; a `commenter` is read-only
	// (its keystrokes are dropped, never appended — the editor stays a viewer).
	const recordHistory = history.recordChange;
	const handleEditorChange = useCallback(
		(change?: PaneChange) => {
			if (canSuggest) recordHistory(change);
		},
		[canSuggest, recordHistory],
	);
	const noopRecord = useCallback(() => {}, []);
	const noopFlush = useCallback(() => {}, []);
	const dismissDraftConflict = useCallback(() => setDraftConflict(null), []);

	const stateRef = useRef<DocumentSyncState | null>(null);
	stateRef.current = {
		wordCount,
		syncStatus: "saved",
		draftConflict,
		dismissDraftConflict,
		markdown: hasFailed ? null : markdown,
		openingMarkdown: null,
		projectionGeneration: `${hostId}:${history.replacements}`,
		hasPendingWrites: history.hasPendingWrites,
		blockedWrite: history.blockedWrite,
		retryBlockedWrite: history.retryBlockedWrite,
		resolveBlockedWrite: history.resolveBlockedWrite,
		handleEditorChange,
		// No owner write path for a grantee — flushing markdown is a no-op.
		flushMarkdown: async () => {},
		recordHistory: canSuggest ? history.recordChange : noopRecord,
		flushHistory: canSuggest ? history.flush : noopFlush,
		hasUnstoredWork: history.hasUnstoredWork,
		retryOpen: hasFailed ? retryOpen : null,
		share: title === null ? null : { title, hasEnded },
	};

	const historyRef = useRef<HistoryController>(history);
	historyRef.current = history;

	// biome-ignore lint/correctness/useExhaustiveDependencies: the text and the save state are the display-relevant triggers; body reads live stateRef
	useEffect(() => {
		if (stateRef.current) onSyncUpdate(documentId, stateRef.current);
	}, [
		documentId,
		wordCount,
		markdown,
		history.replacements,
		history.hasPendingWrites,
		history.blockedWrite,
		draftConflict,
		title,
		canSuggest,
		hasEnded,
		hasFailed,
		onSyncUpdate,
	]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: pointer, node count and pending writes are the relevant triggers
	useEffect(() => {
		onHistoryUpdate(documentId, historyRef.current);
	}, [
		documentId,
		history.currentNodeId,
		history.nodes.length,
		history.hasPendingWrites,
		onHistoryUpdate,
	]);

	return null;
}

export function WorkspaceProvider({
	enabled,
	children,
}: {
	enabled: boolean;
	children: ReactNode;
}) {
	const { userId } = useAuth();
	const { data: documents, error: documentsError } = useLiveQuery(
		api.documents.list,
		enabled ? {} : "skip",
	);
	const { data: sharedWithMe, error: sharedError } = useLiveQuery(
		api.review.listSharedWithMe,
		enabled ? {} : "skip",
	);
	const registryRef = useRef(new DocumentModelRegistry());
	const registry = registryRef.current;
	const syncStoreRef = useRef(new Map<Id<"documents">, DocumentSyncState>());
	const [syncVersion, setSyncVersion] = useState(0);
	const historyStoreRef = useRef(new Map<Id<"documents">, HistoryController>());
	const [historyVersion, setHistoryVersion] = useState(0);

	const validDocumentIds = useMemo(
		() =>
			documents && sharedWithMe
				? new Set([...documents, ...sharedWithMe].map((d) => d._id))
				: null,
		[documents, sharedWithMe],
	);

	const {
		workspace: storedWorkspace,
		setWorkspace,
		scheduleSave,
		loading: workspaceLoading,
	} = useWorkspacePersistence({
		enabled,
		userId: userId ?? null,
		validDocumentIds,
		canOpenUnlisted: documentsError !== null || sharedError !== null,
	});

	const sharedTitlesRef = useRef(new Map<string, string>());
	const knownDocumentIdsRef = useRef(new Set<string>());
	const workspace = useMemo(() => {
		if (!storedWorkspace || !validDocumentIds) return storedWorkspace;
		const keepable = new Set<string>(validDocumentIds);
		for (const [id, { share }] of syncStoreRef.current) {
			if (share) keepable.add(id);
		}
		return withoutLostDocuments(
			storedWorkspace,
			knownDocumentIdsRef.current,
			keepable,
		);
	}, [storedWorkspace, validDocumentIds]);
	useEffect(() => {
		const openedUnlisted =
			!validDocumentIds && storedWorkspace
				? openDocumentIdsFromTree(storedWorkspace.paneTree)
				: [];
		for (const id of validDocumentIds ?? openedUnlisted) {
			knownDocumentIdsRef.current.add(id);
		}
		for (const { _id, title } of sharedWithMe ?? []) {
			sharedTitlesRef.current.set(_id, title);
		}
		if (!workspace || !storedWorkspace || workspace === storedWorkspace) return;
		setWorkspace(workspace);
		scheduleSave(workspace, "automatic");
		const open = new Set(openDocumentIdsFromTree(workspace.paneTree));
		for (const id of openDocumentIdsFromTree(storedWorkspace.paneTree)) {
			const title = sharedTitlesRef.current.get(id);
			if (title && !open.has(id)) {
				toast(`"${title}" is no longer shared with you.`, "info");
			}
		}
	}, [
		workspace,
		storedWorkspace,
		validDocumentIds,
		sharedWithMe,
		setWorkspace,
		scheduleSave,
	]);

	const [documentSwitcherOpen, setDocumentSwitcherOpen] = useState(false);

	const actions = useMemo(
		() => createWorkspaceActions(() => workspace, setWorkspace, scheduleSave),
		[workspace, setWorkspace, scheduleSave],
	);

	const openDocumentIds = useMemo(
		() => (workspace ? openDocumentIdsFromTree(workspace.paneTree) : []),
		[workspace],
	);

	const onSyncUpdate = useCallback(
		(documentId: Id<"documents">, state: DocumentSyncState) => {
			const prev = syncStoreRef.current.get(documentId);
			syncStoreRef.current.set(documentId, state);
			// Re-render consumers only when display-relevant values change; the
			// other function refs in `state` are read lazily via getDocumentSync.
			if (
				!prev ||
				prev.wordCount !== state.wordCount ||
				prev.syncStatus !== state.syncStatus ||
				prev.draftConflict !== state.draftConflict ||
				prev.markdown !== state.markdown ||
				prev.openingMarkdown !== state.openingMarkdown ||
				// An undo can republish identical text; without this the panes never
				// learn that their mode snapshot has been superseded.
				prev.projectionGeneration !== state.projectionGeneration ||
				prev.hasPendingWrites !== state.hasPendingWrites ||
				prev.blockedWrite !== state.blockedWrite ||
				prev.retryOpen !== state.retryOpen ||
				prev.handleEditorChange !== state.handleEditorChange ||
				prev.share?.hasEnded !== state.share?.hasEnded
			) {
				setSyncVersion((v) => v + 1);
			}
		},
		[],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: syncVersion bumps identity when display state changes
	const getDocumentSync = useCallback(
		(documentId: Id<"documents">) =>
			syncStoreRef.current.get(documentId) ?? null,
		[syncVersion],
	);

	const onHistoryUpdate = useCallback(
		(documentId: Id<"documents">, controller: HistoryController) => {
			const prev = historyStoreRef.current.get(documentId);
			historyStoreRef.current.set(documentId, controller);
			if (
				!prev ||
				prev.currentNodeId !== controller.currentNodeId ||
				prev.nodes.length !== controller.nodes.length ||
				prev.hasPendingWrites !== controller.hasPendingWrites
			) {
				setHistoryVersion((v) => v + 1);
			}
		},
		[],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: historyVersion bumps identity when the tree changes
	const getDocumentHistory = useCallback(
		(documentId: Id<"documents">) =>
			historyStoreRef.current.get(documentId) ?? null,
		[historyVersion],
	);

	useEffect(() => {
		const open = new Set(openDocumentIds);
		for (const [documentId, state] of syncStoreRef.current) {
			const isNeeded =
				state.blockedWrite !== null ||
				state.draftConflict !== null ||
				state.hasUnstoredWork();
			if (open.has(documentId) || isNeeded) continue;
			syncStoreRef.current.delete(documentId);
			historyStoreRef.current.delete(documentId);
		}
	}, [openDocumentIds]);

	const contextValue = useMemo(
		() => ({
			workspace,
			actions,
			registry,
			loading: workspaceLoading,
			documentSwitcherOpen,
			setDocumentSwitcherOpen,
			getDocumentSync,
			getDocumentHistory,
		}),
		[
			workspace,
			actions,
			registry,
			workspaceLoading,
			documentSwitcherOpen,
			getDocumentSync,
			getDocumentHistory,
		],
	);

	return (
		<WorkspaceContext.Provider value={contextValue}>
			{openDocumentIds.map((documentId) => (
				<DocumentSyncHost
					key={documentId}
					documentId={documentId}
					activePaneId={workspace?.activePaneId ?? ""}
					registry={registry}
					isOnlyDocument={openDocumentIds.length === 1}
					listedRole={sharedWithMe?.find(({ _id }) => _id === documentId)?.role}
					onSyncUpdate={onSyncUpdate}
					onHistoryUpdate={onHistoryUpdate}
				/>
			))}
			{children}
		</WorkspaceContext.Provider>
	);
}

/** Bridge session for same-document multi-pane live sync. */
export function useBridgeSession(
	documentId: Id<"documents"> | null,
	markdown: string,
): BridgeSession | null {
	const { registry } = useWorkspace();
	const bridge = useLazyModule(liveBridge);

	useEffect(() => {
		if (!documentId || !bridge) return;
		let session = registry.getBridge(documentId);
		if (!session) {
			session = new bridge.BridgeSession(markdown);
			registry.setBridge(documentId, session);
		} else if (!session.isActive()) {
			// Race guard: only re-seed the bridge's in-memory mdast from the reactive
			// server markdown while the bridge is INACTIVE (a single pane / panes still
			// mounting — its mdast bus isn't driving a live cross-pane sync yet, so a
			// refresh is harmless and keeps it current for the next pane). Once the
			// bridge is ACTIVE (rich+raw both connected), the editors own live state and
			// every debounced-autosave echo would otherwise overwrite a just-typed mdast
			// here — reverting the complementary pane. Live deltas flow through
			// handleRichUpdate/handleRawUpdate (version/isApplying-guarded) instead.
			session.setMarkdown(markdown);
		}
	}, [bridge, documentId, markdown, registry]);

	return documentId ? registry.getBridge(documentId) : null;
}

export { getActiveLeaf };
