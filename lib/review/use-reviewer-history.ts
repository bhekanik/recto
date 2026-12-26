"use client";

import { useMutation } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { RefusalCode } from "@/convex/refusalCodes";
import type { EditorHandle } from "@/lib/editor/handle";
import { snapshotText, TextSnapshot } from "@/lib/editor/text-snapshot";
import { type GroupCommit, GroupingController } from "@/lib/history/grouping";
import {
	childrenByParent,
	type DocNode,
	indexNodes,
	materialize,
} from "@/lib/history/materialize";
import type {
	BlockedWrite,
	HistoryController,
	HistoryNode,
} from "@/lib/history/use-document-history";
import { SuggestionBackup, suggestionScope } from "./suggestion-drafts";
import {
	SUGGESTIONS_SAVED,
	SuggestionSaver,
	type SuggestionSaveState,
} from "./suggestion-saver";

/** Refusals whose words tell the reviewer what to do next. */
const EXPLAINED_REFUSALS: ReadonlySet<string> = new Set<RefusalCode>([
	"not_found",
	"review_full",
	"review_history_too_long",
]);

/**
 * Reviewer-mode history controller (plan 010 Phase C).
 *
 * The OWNER's `useDocumentHistory` advances `documents.currentNodeId` and writes
 * `documents.markdown`. A REVIEWER must do neither. This controller is the
 * isolation boundary in the client: it seeds the editor ONCE from
 * `review.getReviewerDocument` (the owner's text, or the reviewer's own open
 * suggestions), then on every edit it appends an immutable node to the reviewer's
 * OWN shadow branch via `review.reviewerAppend` — the only mutation it ever calls.
 * Undo and redo walk a local tree; {@link SuggestionSaver} sends the resulting
 * text, so the branch always ends at what the reviewer sees.
 *
 * It NEVER imports or calls the owner-only document autosave / pointer-advance
 * mutations (the plan's done criteria assert this with a grep over lib/review).
 * The owner's live document is untouched until the owner accepts the branch —
 * that merge happens server-side in `review.acceptBranch`.
 *
 * Exposes the same `HistoryController` shape as `useDocumentHistory` so the
 * workspace can mount it interchangeably, but version-tagging is a no-op (a
 * reviewer tags nothing on the owner's tree).
 */
export function useReviewerHistory(args: {
	documentId: Id<"documents"> | null;
	reviewerUserId: string;
	getEditorHandle: () => EditorHandle | null;
	/** The text the reviewer opens. */
	seedMarkdown: string | undefined;
	startedFrom?: string;
	unsentMarkdown?: string | null;
	takenDraftIds?: string[];
	/** The stored node the reviewer's next suggestion is written on. */
	baseNodeId: string | undefined;
	baseMarkdown: string | undefined;
	enabled: boolean;
	/** A commenter changes nothing, so their page must leave stored text alone. */
	canSuggest: boolean;
}): HistoryController & {
	hasUnstoredWork: () => boolean;
	markdown: string | null;
	/** Counts the times the whole text was replaced: on open, undo and redo. */
	replacements: number;
	recordChange: (opts?: {
		structural?: boolean;
		handle?: EditorHandle | null;
	}) => void;
} {
	const {
		documentId,
		reviewerUserId,
		getEditorHandle,
		seedMarkdown,
		startedFrom,
		unsentMarkdown = null,
		takenDraftIds,
		baseNodeId,
		baseMarkdown,
		enabled,
		canSuggest,
	} = args;

	const reviewerAppend = useMutation(api.review.reviewerAppend);

	// The reviewer's OWN branch nodes (base node + each appended node), kept local
	// so the branch is undoable without re-reading the owner's reactive history.
	const [localNodes, setLocalNodes] = useState<HistoryNode[]>([]);
	const [currentNodeId, setCurrentNodeId] = useState<string | null>(null);
	const [markdown, setMarkdown] = useState<string | null>(null);
	const [replacements, setReplacements] = useState(0);
	const [hasDraft, setHasDraft] = useState(false);
	const [saveState, setSaveState] =
		useState<SuggestionSaveState>(SUGGESTIONS_SAVED);

	const controllerRef = useRef<GroupingController | null>(null);
	const hydratedRef = useRef(false);
	const getHandleRef = useRef(getEditorHandle);
	getHandleRef.current = getEditorHandle;
	const currentNodeIdRef = useRef<string | null>(null);
	const saverRef = useRef<SuggestionSaver | null>(null);
	const backupRef = useRef<SuggestionBackup | null>(null);
	const shownTextRef = useRef<TextSnapshot | null>(null);

	const updateBackup = useCallback(() => {
		const saver = saverRef.current;
		const text = shownTextRef.current;
		if (!saver || !text) return;
		if (controllerRef.current?.hasPendingDraft || saver.hasUnsavedText) {
			backupRef.current?.keep(text, saver.base);
		} else {
			backupRef.current?.clear();
		}
	}, []);

	const flush = useCallback(() => {
		getHandleRef.current()?.reportLastEdit?.();
		controllerRef.current?.flush();
	}, []);
	const noteDraft = useCallback(() => {
		setHasDraft(controllerRef.current?.hasPendingDraft ?? false);
		updateBackup();
	}, [updateBackup]);

	useEffect(() => {
		const warnIfUnsaved = (event: BeforeUnloadEvent) => {
			flush();
			if (saverRef.current?.hasUnsavedText) event.preventDefault();
		};
		window.addEventListener("beforeunload", warnIfUnsaved);
		return () => {
			window.removeEventListener("beforeunload", warnIfUnsaved);
			flush();
			saverRef.current?.retry();
		};
	}, [flush]);

	const nodes = localNodes;
	const nodesById = useMemo(() => indexNodes(nodes), [nodes]);
	const nodesByIdRef = useRef(nodesById);
	nodesByIdRef.current = nodesById;

	const setPointer = useCallback((nodeId: string) => {
		currentNodeIdRef.current = nodeId;
		setCurrentNodeId(nodeId);
	}, []);

	const onCommit = useCallback(
		(commit: GroupCommit) => {
			const historyNode: HistoryNode = {
				nodeId: commit.nodeId,
				parentNodeId: commit.parentNodeId,
				patch: commit.patch,
				snapshot: commit.snapshot,
				selection: commit.selection,
				origin: `review:${reviewerUserId}`,
				createdAt: Date.now(),
			};
			nodesByIdRef.current = new Map(nodesByIdRef.current).set(
				commit.nodeId,
				historyNode,
			);
			setLocalNodes((prev) => [...prev, historyNode]);
			setPointer(commit.nodeId);
			setMarkdown(commit.markdown);
			saverRef.current?.save(commit.markdown, commit.selection);
			noteDraft();
		},
		[reviewerUserId, setPointer, noteDraft],
	);

	// Hydrate the grouping controller once the seed markdown + base node are known.
	useEffect(() => {
		if (!enabled || !documentId) return;
		if (hydratedRef.current) return;
		if (
			seedMarkdown === undefined ||
			baseNodeId === undefined ||
			baseMarkdown === undefined
		) {
			return;
		}

		// The opened text is the root of the local tree, so undo stops there.
		const baseNode: HistoryNode = {
			nodeId: baseNodeId,
			parentNodeId: null,
			patch: JSON.stringify({ from: 0, to: 0, insert: seedMarkdown }),
			snapshot: seedMarkdown,
			selection: null,
			origin: "review-base",
			createdAt: Date.now(),
		};
		setLocalNodes([baseNode]);
		setPointer(baseNodeId);
		setMarkdown(seedMarkdown);
		setReplacements((count) => count + 1);
		saverRef.current = new SuggestionSaver({
			parentNodeId: baseNodeId,
			parentMarkdown: baseMarkdown,
			branchMarkdown: seedMarkdown,
			startedFrom,
			send: (node) => reviewerAppend({ documentId, ...node }),
			onChange: (state) => {
				setSaveState(state);
				updateBackup();
			},
		});
		if (canSuggest) {
			backupRef.current = new SuggestionBackup(
				suggestionScope(reviewerUserId, documentId),
				takenDraftIds ?? [],
			);
		}
		shownTextRef.current = new TextSnapshot(unsentMarkdown ?? seedMarkdown);

		controllerRef.current = new GroupingController({
			rootNodeId: baseNodeId,
			rootMarkdown: seedMarkdown,
			onCommit,
			onUnchanged: noteDraft,
		});
		hydratedRef.current = true;
		if (unsentMarkdown === null) {
			updateBackup();
			return;
		}
		controllerRef.current.record(unsentMarkdown, null, { structural: true });
	}, [
		enabled,
		canSuggest,
		documentId,
		reviewerUserId,
		seedMarkdown,
		startedFrom,
		unsentMarkdown,
		takenDraftIds,
		baseNodeId,
		baseMarkdown,
		onCommit,
		reviewerAppend,
		setPointer,
		noteDraft,
		updateBackup,
	]);

	const recordChange = useCallback(
		(opts?: { structural?: boolean; handle?: EditorHandle | null }) => {
			const controller = controllerRef.current;
			if (!controller) return;
			try {
				const handle = opts?.handle ?? getHandleRef.current();
				if (!handle) return;
				const caret = handle.exportCaret();
				const text = snapshotText(handle);
				shownTextRef.current = text;
				controller.record(
					text,
					{ anchor: caret.anchor, head: caret.head },
					{ structural: opts?.structural },
				);
				noteDraft();
			} catch {
				// Append-only — never disturb the edit path.
			}
		},
		[noteDraft],
	);

	const materializeAt = useCallback(
		(nodeId: string) => {
			if (!nodesById.has(nodeId)) return null;
			try {
				return materialize(nodeId, nodesById);
			} catch {
				return null;
			}
		},
		[nodesById],
	);

	const navigateTo = useCallback(
		(nodeId: string) => {
			const controller = controllerRef.current;
			const map = nodesByIdRef.current;
			if (!map.has(nodeId)) return;
			flush();
			let markdown: string;
			try {
				markdown = materialize(nodeId, map);
			} catch {
				return;
			}
			const handle = getHandleRef.current();
			handle?.seed(markdown, { programmatic: true });
			const node = map.get(nodeId);
			if (node?.selection && handle) {
				handle.importCaret({
					offset: node.selection.head,
					anchor: node.selection.anchor,
					head: node.selection.head,
				});
			}
			controller?.setCurrent(nodeId, markdown);
			setPointer(nodeId);
			setMarkdown(markdown);
			setReplacements((count) => count + 1);
			shownTextRef.current = new TextSnapshot(markdown);
			saverRef.current?.save(markdown, node?.selection ?? null);
			noteDraft();
		},
		[flush, setPointer, noteDraft],
	);

	const undo = useCallback(() => {
		saverRef.current?.saveOnce(() => {
			flush();
			const map = nodesByIdRef.current;
			const parent = map.get(currentNodeIdRef.current ?? "")?.parentNodeId;
			if (parent && map.has(parent)) navigateTo(parent);
		});
	}, [flush, navigateTo]);

	const redo = useCallback(() => {
		const id = currentNodeIdRef.current;
		if (!id) return;
		const children = childrenByParent(nodes as DocNode[]).get(id);
		if (!children || children.length === 0) return;
		const target = children[children.length - 1];
		if (target) navigateTo(target);
	}, [navigateTo, nodes]);

	const canUndo = useMemo(() => {
		const node = currentNodeId ? nodesById.get(currentNodeId) : null;
		return Boolean(node?.parentNodeId && nodesById.has(node.parentNodeId));
	}, [currentNodeId, nodesById]);

	const canRedo = useMemo(() => {
		if (!currentNodeId) return false;
		const children = childrenByParent(nodes as DocNode[]).get(currentNodeId);
		return Boolean(children && children.length > 0);
	}, [currentNodeId, nodes]);

	// A reviewer never restores/tags/commits-programmatically on the owner's tree.
	const noopRestore = useCallback(() => {}, []);
	const noopTag = useCallback(async () => false, []);
	const noopCommitProgrammatic = useCallback(() => null, []);

	// A reviewer edits their own shadow branch through review.reviewerAppend, not
	// commitEdit, so there is no head compare-and-set and no remote pointer to
	// reconcile against. Reporting "nothing pending, nothing to project" keeps
	// the sync hook on its own seeding path for this surface.
	const getHeadNodeId = useCallback(() => currentNodeIdRef.current, []);
	const getRecordedText = useCallback(
		() => controllerRef.current?.currentMarkdown ?? null,
		[],
	);
	const noHeldText = useCallback(() => null, []);
	const noPendingDraft = useCallback(() => false, []);
	const hasUnstoredWork = useCallback(
		() => backupRef.current?.isUnstored ?? false,
		[],
	);
	const noRemoteToReconcile = useCallback(() => true, []);
	const retrySave = useCallback(() => {
		flush();
		saverRef.current?.retry();
	}, [flush]);
	const keepTextUnsaved = useCallback(
		() => saverRef.current?.clearFailure(),
		[],
	);
	const blockedWrite = useMemo<BlockedWrite | null>(
		() =>
			saveState.failure && {
				kind: "commit",
				message:
					saveState.failure.code === "not_found"
						? "You can no longer suggest changes to this draft. Copy your text to keep it."
						: saveState.failure.message,
				isExplained: EXPLAINED_REFUSALS.has(saveState.failure.code ?? ""),
				terminal: saveState.failure.terminal,
				code: saveState.failure.code,
				discards: { commits: 0, aiCommits: 0, pointers: 0, versions: 0 },
			},
		[saveState.failure],
	);

	return {
		markdown,
		replacements,
		retryOpen: null,
		nodes,
		currentNodeId,
		canUndo,
		canRedo,
		undo,
		redo,
		navigateTo,
		restoreVersion: noopRestore,
		recordChange,
		commitProgrammatic: noopCommitProgrammatic,
		// A reviewer suggests text; alternatives and ghosts are the owner's.
		commitWriting: noopCommitProgrammatic,
		flush,
		tagVersion: noopTag,
		materializeAt,
		getHeadNodeId,
		getRecordedText,
		getHeldText: noHeldText,
		hasPendingWrites: saveState.isPending || hasDraft,
		hasQueuedWrites: () => saveState.isPending || hasDraft,
		blockedWrite,
		retryBlockedWrite: retrySave,
		resolveBlockedWrite: keepTextUnsaved,
		hasPendingDraft: noPendingDraft,
		hasUnstoredWork,
		reconcileRemote: noRemoteToReconcile,
	};
}
