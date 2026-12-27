"use client";

import { useMutation } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import { snapshotText, TextSnapshot } from "@/lib/editor/text-snapshot";
import type { DraftConflict } from "@/lib/history/draft-lineage";
import {
	claimDrafts,
	clearDraft,
	type DraftLineage,
	keepDraftAside,
	loadDraft,
	newProjectionId,
	type ProjectionKind,
	type RecoverableDraft,
	releaseKeptDraft,
	saveDraft,
	takeRecoverableDrafts,
} from "@/lib/sync/draft-buffer";
import { canDetectLiveTabs, releaseItem } from "@/lib/sync/tab-identity";
import { readTextFacts } from "@/lib/sync/text-facts";
import { toast } from "@/lib/ui/toast";

export const DEBOUNCE_MS = 500;

/**
 * `unsynced` is ordinary: we have work the server has not confirmed, and it
 * clears on its own — Convex keeps a mutation pending across a disconnection
 * and retries until the server answers. `unresolved` is the one that needs the
 * writer: the server REFUSED a write, so it will never clear by waiting.
 */
export type SyncStatus =
	| "idle"
	| "saving"
	| "saved"
	| "unsynced"
	| "unresolved";

/** Unsaved work waiting on the server. */
export type PendingProjection = {
	id: string;
	/**
	 * `draft` is plain autosaved markdown; `commit` is a node the undo tree
	 * created; `pointer` is a move that changes no text at all. They are not
	 * interchangeable: matching content proves a DRAFT was reverted, but a node
	 * commit is a separate fact the server must confirm, and a pointer move
	 * changes nothing a content match could speak for.
	 */
	kind: ProjectionKind;
	markdown: string;
	asTyped?: boolean;
	/** For pointer work: the node the move was trying to reach. */
	pointerNodeId?: string;
};

type UseDocumentSyncArgs = {
	documentId: Id<"documents"> | null;
	getEditorHandle: () => EditorHandle | null;
	serverMarkdown: string | undefined;
	serverUpdatedAt: number | undefined;
	enabled: boolean;
	deriveTitle?: (markdown: string) => string | undefined;
	isManualTitle?: boolean;
	/**
	 * The undo-tree head this device's text belongs to, read at flush time. The
	 * server rejects a draft written against a head another device has moved on
	 * from, so this is what keeps `documents.markdown` in step with
	 * `documents.currentNodeId` (ADR-19).
	 */
	getCurrentHeadNodeId?: () => string | null;
	getDraftLineage?: () => DraftLineage | null;
	/** Local keystrokes the undo tree has not captured yet (history hook). */
	getHasPendingDraft?: () => boolean;
	getIsCommitted?: (markdown: string) => boolean;
	/**
	 * Ask the history hook to project the server's undo-tree state into the
	 * editor. Returns false when it deferred, in which case this hook must not
	 * mark the revision handled — the projection is retried.
	 */
	reconcileRemote?: () => boolean;
};

type UseDocumentSyncResult = {
	wordCount: number;
	syncStatus: SyncStatus;
	draftConflict: DraftConflict | null;
	handleEditorChange: (text?: TextSnapshot) => void;
	flushSync: () => Promise<void>;
	flushMarkdown: () => Promise<void>;
	getCurrentMarkdown: () => string;
	/** Called by the history hook once it has projected remote state (R3). */
	acceptRemoteProjection: (
		markdown: string,
		serverUpdatedAt: number,
		resolvedProjectionId?: string,
	) => void;
	/** The server revision the editor currently reflects (ADR-19, Y1). */
	getBaselineUpdatedAt: () => number;
	recoveryReady: boolean;
	/** A draft restored from storage on open, resolved without an editor. */
	getRecoveredDraft: () => RecoverableDraft | null;
	getKeptDrafts: () => RecoverableDraft[];
	keepRecoveredDraft: () => void;
	settleKeptDraft: (projectionId: string) => void;
	reportDraftConflict: (conflict: DraftConflict) => void;
	dismissDraftConflict: () => void;
	/** The unsaved work on screen, or null when everything is acknowledged. */
	getPendingProjectionId: () => string | null;
	getIsBackedUp: () => boolean;
	hasUnstoredWork: () => boolean;
	/** Report a recovered draft the history hook has put on screen (unsaved). */
	adoptRecoveredDraft: (markdown: string, projectionId: string) => void;
	/** A local transition is on screen but the server has not taken it yet. */
	markLocalProjectionPending: (
		markdown: string,
		projectionId: string,
		kind: ProjectionKind,
		pointerNodeId?: string,
	) => void;
	/** That transition was accepted (or refused) by the server. */
	settleLocalProjection: (settled: {
		projectionId: string;
		markdown: string;
		serverUpdatedAt: number;
		ok: boolean;
	}) => void;
};

/** Whether a reactive query update is from a remote writer (not this client's echo). */
export function isRemoteServerUpdate(
	serverUpdatedAt: number,
	lastWrittenUpdatedAt: number,
	expectedUpdatedAt: number,
): boolean {
	if (serverUpdatedAt <= lastWrittenUpdatedAt) return false;
	if (serverUpdatedAt === expectedUpdatedAt) return false;
	return true;
}

/** Debounced editor↔Convex sync with D11 hydrate-on-idle contract. */
export function useDocumentSync({
	documentId,
	getEditorHandle,
	serverMarkdown,
	serverUpdatedAt,
	enabled,
	deriveTitle,
	isManualTitle = false,
	getCurrentHeadNodeId,
	getDraftLineage,
	getHasPendingDraft,
	getIsCommitted,
	reconcileRemote,
}: UseDocumentSyncArgs): UseDocumentSyncResult {
	const updateMarkdown = useMutation(api.documents.updateMarkdown);

	const [wordCount, setWordCount] = useState(0);
	const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
	const [draftConflict, setDraftConflict] = useState<DraftConflict | null>(
		null,
	);

	const expectedUpdatedAtRef = useRef<number>(0);
	// The server revision the EDITOR is actually showing. Distinct from
	// expectedUpdatedAtRef, which is a compare-and-set token: that one advances
	// when a remote update is DEFERRED, so that a later save can still pass the
	// CAS. Using it to answer "is this newer than what the writer sees" made a
	// deferred projection look already-seen and project stale text over a draft.
	const projectedBaselineUpdatedAtRef = useRef<number>(0);
	const lastWrittenUpdatedAtRef = useRef<number>(0);
	const lastHandledServerUpdatedAtRef = useRef<number>(0);
	const hasSeededRef = useRef(false);
	// Draft recovery is resolved from storage alone. Gating it on an editor
	// handle lost the draft entirely when the only pane was preview (which
	// registers no handle).
	const recoveredRef = useRef<RecoverableDraft | null>(null);
	const keptDraftsRef = useRef<RecoverableDraft[]>([]);
	const [recoveryReady, setRecoveryReady] = useState(false);
	const lastStoredIdRef = useRef<string | null>(null);
	const storageWarnedRef = useRef(false);
	// The unsaved work currently on screen. Acknowledgements match on its id,
	// never on text: equality cannot tell our own write coming back from
	// someone else's that happens to carry the same words, and a stale host
	// acknowledging an old commit would otherwise clear a newer draft.
	//
	// `kind` matters because two nodes can hold identical markdown: a content
	// match proves a text draft was reverted, but says nothing about whether a
	// pointer move landed, so it must never retire pointer work.
	const pendingProjectionRef = useRef<PendingProjection | null>(null);
	// The newest server revision any acknowledgement has accepted. Only the
	// owner of that revision may declare what the server now holds.
	const lastAcceptedRevisionRef = useRef(0);
	const pendingTextRef = useRef<TextSnapshot | null>(null);
	const flushInFlightRef = useRef(false);
	const pendingFlushAfterInFlightRef = useRef(false);
	// null means "nothing has been flushed yet", which "" cannot express: an
	// intentionally empty recovered draft equalled the initial value and was
	// skipped by the no-op fast path, so it was never written.
	const lastFlushedMarkdownRef = useRef<string | null>(null);
	const getEditorHandleRef = useRef(getEditorHandle);
	getEditorHandleRef.current = getEditorHandle;

	// Reset seed state when document changes
	// biome-ignore lint/correctness/useExhaustiveDependencies: intentional reset on document switch
	useEffect(() => {
		hasSeededRef.current = false;
		expectedUpdatedAtRef.current = 0;
		lastWrittenUpdatedAtRef.current = 0;
		lastHandledServerUpdatedAtRef.current = 0;
		lastFlushedMarkdownRef.current = null;
		projectedBaselineUpdatedAtRef.current = 0;
		recoveredRef.current = null;
		keptDraftsRef.current = [];
		lastStoredIdRef.current = null;
		setRecoveryReady(false);
		pendingProjectionRef.current = null;
		lastAcceptedRevisionRef.current = 0;
	}, [documentId]);

	const keepRecoveredDraft = useCallback(() => {
		const recovered = recoveredRef.current;
		if (!documentId || recovered === null) return;
		recoveredRef.current = null;
		keptDraftsRef.current = [...keptDraftsRef.current, recovered];
		keepDraftAside(documentId, recovered);
	}, [documentId]);

	const setPending = useCallback(
		(pending: PendingProjection) => {
			pendingProjectionRef.current = pending;
			if (!documentId || !hasSeededRef.current) return;
			const stored = saveDraft(documentId, pending.markdown, pending.id, {
				kind: pending.kind,
				pointerNodeId: pending.pointerNodeId,
				asTyped: pending.asTyped,
				...getDraftLineage?.(),
			});
			if (stored) {
				lastStoredIdRef.current = pending.id;
				return;
			}
			if (storageWarnedRef.current) return;
			storageWarnedRef.current = true;
			toast(
				"This browser can't keep a backup of your unsaved text. Keep this tab open until it says Saved.",
				"error",
			);
		},
		[documentId, getDraftLineage],
	);

	/**
	 * Record where the server got to. Revisions only ever move forwards, and
	 * only the acknowledgement that owns the newest accepted revision may say
	 * what the server now holds — an older completion arriving late would
	 * otherwise declare its stale text to be the current baseline. A null
	 * `markdown` is a refusal: it says how new the server is, not what is shown.
	 */
	const observeServerRevision = useCallback(
		(serverUpdatedAt: number, markdown: string | null) => {
			if (serverUpdatedAt <= 0) return;
			expectedUpdatedAtRef.current = Math.max(
				expectedUpdatedAtRef.current,
				serverUpdatedAt,
			);
			lastWrittenUpdatedAtRef.current = Math.max(
				lastWrittenUpdatedAtRef.current,
				serverUpdatedAt,
			);
			lastHandledServerUpdatedAtRef.current = Math.max(
				lastHandledServerUpdatedAtRef.current,
				serverUpdatedAt,
			);
			if (markdown === null) return;
			projectedBaselineUpdatedAtRef.current = Math.max(
				projectedBaselineUpdatedAtRef.current,
				serverUpdatedAt,
			);
			if (serverUpdatedAt < lastAcceptedRevisionRef.current) return;
			lastAcceptedRevisionRef.current = serverUpdatedAt;
			lastFlushedMarkdownRef.current = markdown;
		},
		[],
	);

	/**
	 * Retire the pending work an acknowledgement names, if it is still ours to
	 * retire. A stored record this host did not write blocks it: hosts in one tab
	 * share the stored copy, so a host acknowledging its own old write would
	 * otherwise delete a draft another host had written since. An older record of
	 * this host's own, left behind by a failed write, does not.
	 *
	 * `retirable` is required rather than defaulting to "any kind", because the
	 * permissive answer is the one that loses work: it is what let a markdown
	 * save retire a pointer move the server had never taken.
	 */
	const retirePending = useCallback(
		(
			projectionId: string,
			retirable: ReadonlyArray<ProjectionKind>,
		): boolean => {
			if (!documentId) return false;
			const pending = pendingProjectionRef.current;
			if (pending?.id !== projectionId) return false;
			// Each kind of work is retired by its OWN acknowledgement. A markdown
			// write proves the text reached the server; it proves nothing about a
			// node commit or a pointer move, and after a reload the recovered
			// pointer work carries the id the autosave then reuses — so without
			// this the automatic save deleted the recovery record and reported
			// "Saved" for a move the server never took.
			if (!retirable.includes(pending.kind)) return false;
			const stored = loadDraft(documentId);
			if (
				stored &&
				stored.projectionId !== projectionId &&
				stored.projectionId !== lastStoredIdRef.current
			) {
				return false;
			}
			pendingProjectionRef.current = null;
			pendingTextRef.current = null;
			clearDraft(documentId);
			setSyncStatus("saved");
			return true;
		},
		[documentId],
	);

	const retireDraft = useCallback(
		(projectionId: string, markdown: string) => {
			const pending = pendingProjectionRef.current;
			if (pending?.id !== projectionId || pending.kind !== "draft") return;
			if (getIsCommitted?.(markdown) ?? true) {
				retirePending(projectionId, ["draft"]);
				return;
			}
			setSyncStatus("unsynced");
			if (getHasPendingDraft?.()) debouncedSaveRef.current();
		},
		[getHasPendingDraft, getIsCommitted, retirePending],
	);

	const performFlush = useCallback(async (): Promise<
		"done" | "skipped" | "retry"
	> => {
		if (!documentId) return "skipped";

		getEditorHandleRef.current()?.reportLastEdit?.();
		const text = pendingTextRef.current;
		if (text === null) return "skipped";
		const markdown = text.toCanonical();
		const words = readTextFacts(markdown).wordCount;
		setWordCount(words);

		const expected = expectedUpdatedAtRef.current;
		if (expected === 0) return "skipped";

		// R1: without a head there is no compare-and-set, and a headless write
		// would land under whichever branch currently owns the document. The
		// draft stays dirty; workspace-context re-flushes once history hydrates.
		// An edit that was taken back has nothing to write, so it needs no head.
		if (getCurrentHeadNodeId && getCurrentHeadNodeId() === null) {
			setSyncStatus("unsynced");
			const pending = pendingProjectionRef.current;
			if (pending) retireDraft(pending.id, markdown);
			return "skipped";
		}

		// The text already matches what the server holds, so there is nothing
		// to write. That proves a TEXT draft was reverted; it proves nothing
		// about a pointer move, because two nodes can carry identical markdown
		// and retiring pointer work here lost an undo the server never took.
		if (markdown === lastFlushedMarkdownRef.current) {
			const pending = pendingProjectionRef.current;
			// Only a plain autosaved DRAFT. A node commit is a separate fact —
			// the tree gained a node — that an identical body says nothing about,
			// and retiring it here reported an unsaved node as saved.
			if (pending) {
				retireDraft(pending.id, markdown);
			} else if (!pending) {
				pendingTextRef.current = null;
				setSyncStatus("saved");
			}
			return "done";
		}

		// Claim identity only now, with a write actually going out. Creating it
		// earlier marked the document dirty on every no-op flush, which left a
		// pending id nothing would ever acknowledge.
		const pending: PendingProjection = pendingProjectionRef.current ?? {
			id: newProjectionId(),
			kind: "draft",
			markdown,
		};
		if (pendingProjectionRef.current === null) setPending(pending);
		const projectionId = pending.id;
		setSyncStatus("saving");

		try {
			const derivedTitle =
				!isManualTitle && deriveTitle ? deriveTitle(markdown) : undefined;
			const result = await updateMarkdown({
				documentId,
				markdown,
				wordCount: words,
				expectedUpdatedAt: expected,
				title: derivedTitle,
				expectedHeadNodeId: getCurrentHeadNodeId?.() ?? undefined,
			});

			if (result.headMoved) {
				// Another device owns the head now. Retrying would republish this
				// draft on top of their branch, detaching documents.markdown from
				// documents.currentNodeId.
				//
				// The draft deliberately stays DIRTY. Only a completed projection
				// clears it (acceptRemoteProjection): dropping it here would
				// discard the writer's text before anything had replaced it. When
				// that projection came first, or the edit was taken back, nothing is
				// left to save.
				if (pendingProjectionRef.current) setSyncStatus("unsynced");
				retireDraft(projectionId, markdown);
				return "done";
			}

			if (result.stale) {
				observeServerRevision(result.updatedAt, null);
				return "retry";
			}

			observeServerRevision(result.updatedAt, markdown);
			// Only retire what this write actually carried, and only if what it
			// carried was a plain text draft. The writer may have typed on while
			// it was in flight, and that text is still unsaved.
			retireDraft(projectionId, markdown);
			return "done";
		} catch {
			setSyncStatus("unsynced");
			return "done";
		}
	}, [
		documentId,
		deriveTitle,
		getCurrentHeadNodeId,
		isManualTitle,
		observeServerRevision,
		retireDraft,
		setPending,
		updateMarkdown,
	]);

	const flush = useCallback(async () => {
		if (flushInFlightRef.current) {
			pendingFlushAfterInFlightRef.current = true;
			return;
		}

		flushInFlightRef.current = true;
		try {
			do {
				pendingFlushAfterInFlightRef.current = false;
				let outcome = await performFlush();
				while (outcome === "retry") {
					outcome = await performFlush();
				}
			} while (pendingFlushAfterInFlightRef.current);
		} finally {
			flushInFlightRef.current = false;
		}
	}, [performFlush]);

	const saveInBackground = useCallback(() => {
		if (getHasPendingDraft?.()) {
			debouncedSaveRef.current();
			return;
		}
		const pending = pendingProjectionRef.current;
		if (
			pending?.kind === "commit" &&
			pending.markdown === pendingTextRef.current?.toCanonical()
		) {
			return;
		}
		void flush();
	}, [flush, getHasPendingDraft]);

	// maxWait guarantees a flush even while the writer never pauses (D11 safety
	// net): a continuous typist still persists at least every ~5s.
	const debouncedSave = useDebouncedCallback(saveInBackground, DEBOUNCE_MS, {
		maxWait: 5000,
	});
	const debouncedSaveRef = useRef(debouncedSave);
	debouncedSaveRef.current = debouncedSave;
	const flushRef = useRef(flush);
	flushRef.current = flush;

	const flushMarkdown = useCallback(async () => {
		debouncedSave.cancel();
		await flush();
	}, [debouncedSave, flush]);

	const flushSync = useCallback(async () => {
		debouncedSave.cancel();
		await flush();
		while (flushInFlightRef.current) {
			await new Promise((r) => setTimeout(r, 10));
		}
	}, [debouncedSave, flush]);

	const getBaselineUpdatedAt = useCallback(
		() => projectedBaselineUpdatedAtRef.current,
		[],
	);

	const getCurrentMarkdown = useCallback(() => {
		return (
			getEditorHandleRef.current()?.getCanonicalMarkdown() ??
			pendingTextRef.current?.toCanonical() ??
			""
		);
	}, []);

	const handleEditorChange = useCallback(
		(change?: TextSnapshot) => {
			const editorRef = getEditorHandleRef.current();
			if (!editorRef) return;
			const text = change ?? snapshotText(editorRef);
			pendingTextRef.current = text;
			setSyncStatus("unsynced");
			debouncedSave();
			keepRecoveredDraft();
			// Typing supersedes whatever was pending: a later acknowledgement of the
			// older work must not retire this text.
			setPending({
				id: newProjectionId(),
				kind: "draft",
				markdown: text.isSerialized ? text.toCanonical() : text.typed,
				asTyped: !text.isSerialized,
			});
		},
		[debouncedSave, keepRecoveredDraft, setPending],
	);

	// Resolve draft recovery on open. Deliberately NOT gated on an editor
	// handle: a preview-only pane registers none, and waiting for one meant the
	// draft was never recovered at all — history then read an empty editor as
	// "no local input", accepted server text, and cleared the draft from storage.
	useEffect(() => {
		if (!enabled || !documentId || serverMarkdown === undefined) return;
		if (hasSeededRef.current) return;
		let cancelled = false;
		let interval: number | null = null;

		const recover = (claimedItems: ReadonlyMap<string, string> | null) => {
			if (cancelled) {
				for (const key of claimedItems?.keys() ?? []) releaseItem(key);
				return;
			}
			const typedAlready = pendingProjectionRef.current;
			const { current, kept } = takeRecoverableDrafts(
				documentId,
				claimedItems,
				typedAlready !== null,
			);
			recoveredRef.current = current;
			keptDraftsRef.current = kept;
			lastStoredIdRef.current = current?.projectionId ?? null;
			expectedUpdatedAtRef.current = serverUpdatedAt ?? 0;
			lastWrittenUpdatedAtRef.current = serverUpdatedAt ?? 0;
			lastHandledServerUpdatedAtRef.current = serverUpdatedAt ?? 0;
			hasSeededRef.current = true;
			if (typedAlready) setPending(typedAlready);
			setRecoveryReady(true);

			// With a projection owner, the history hook decides what reaches the
			// editor — it is the only thing that can tell a trustworthy draft from a
			// legacy body. Without one (the reviewer surface) this hook still seeds.
			if (reconcileRemote) return;

			const markdown = current?.markdown ?? serverMarkdown;
			const trySeed = (): boolean => {
				const editorRef = getEditorHandleRef.current();
				if (!editorRef) return false;
				editorRef.seed(markdown, { programmatic: true });
				setWordCount(readTextFacts(markdown).wordCount);
				lastFlushedMarkdownRef.current = markdown;
				projectedBaselineUpdatedAtRef.current = serverUpdatedAt ?? 0;
				return true;
			};
			if (trySeed()) return;
			interval = window.setInterval(() => {
				if (trySeed() && interval !== null) window.clearInterval(interval);
			}, 50);
		};

		if (canDetectLiveTabs()) void claimDrafts(documentId).then(recover);
		else recover(null);

		return () => {
			cancelled = true;
			if (interval !== null) window.clearInterval(interval);
		};
	}, [
		enabled,
		documentId,
		reconcileRemote,
		serverMarkdown,
		serverUpdatedAt,
		setPending,
	]);

	const getRecoveredDraft = useCallback(() => recoveredRef.current, []);
	const getKeptDrafts = useCallback(() => keptDraftsRef.current, []);

	const settleKeptDraft = useCallback(
		(projectionId: string) => {
			keptDraftsRef.current = keptDraftsRef.current.filter(
				(draft) => draft.projectionId !== projectionId,
			);
			if (!documentId) return;
			releaseKeptDraft(documentId, projectionId);
			const pending = pendingProjectionRef.current;
			if (pending && pending.id !== lastStoredIdRef.current) {
				setPending(pending);
			}
		},
		[documentId, setPending],
	);

	const dismissDraftConflict = useCallback(() => setDraftConflict(null), []);

	/**
	 * A local transition (an AI accept, a version restore, an undo) is showing,
	 * but the server has not acknowledged it. Programmatic seeds never reach
	 * `handleEditorChange`, so without this nothing would mark them dirty: a
	 * rejected commit would lose the text on reload, with no recovery copy and a
	 * status still reading "saved".
	 */
	const markLocalProjectionPending = useCallback(
		(
			markdown: string,
			projectionId: string,
			kind: ProjectionKind,
			pointerNodeId?: string,
		) => {
			setWordCount(readTextFacts(markdown).wordCount);
			const typed = pendingProjectionRef.current;
			const typedText = pendingTextRef.current;
			const editorRef = getEditorHandleRef.current();
			if (
				kind === "commit" &&
				typed?.kind === "draft" &&
				typedText !== null &&
				editorRef !== null &&
				!(typedText.isSerialized && typedText.toCanonical() === markdown) &&
				typedText.typed === snapshotText(editorRef).typed
			) {
				setPending(typed);
				return;
			}
			pendingTextRef.current = new TextSnapshot(markdown);
			recoveredRef.current = null;
			// The kind is persisted too: on reload a pointer move must still be
			// recognisable as one, or recovery judges it by its body and throws it
			// away.
			setPending({ id: projectionId, kind, markdown, pointerNodeId });
			setSyncStatus("unsynced");
		},
		[setPending],
	);

	/** The server took it (or did not). Only success may retire the draft. */
	const settleLocalProjection = useCallback(
		(settled: {
			projectionId: string;
			markdown: string;
			serverUpdatedAt: number;
			ok: boolean;
		}) => {
			// A refused write stays dirty, stays recoverable.
			if (settled.ok) {
				observeServerRevision(settled.serverUpdatedAt, settled.markdown);
				// Whatever the write carried: this IS that write's own acknowledgement,
				// which is the only thing entitled to speak for any of the three.
				retirePending(settled.projectionId, ["draft", "commit", "pointer"]);
			}
			if (
				pendingProjectionRef.current?.kind === "draft" &&
				!debouncedSaveRef.current.isPending()
			) {
				debouncedSaveRef.current();
			}
		},
		[observeServerRevision, retirePending],
	);

	const getPendingProjectionId = useCallback(
		() => pendingProjectionRef.current?.id ?? null,
		[],
	);
	const getIsBackedUp = useCallback(() => {
		const pending = pendingProjectionRef.current;
		return pending === null || pending.id === lastStoredIdRef.current;
	}, []);
	const hasUnstoredWork = useCallback(
		() =>
			!getIsBackedUp() ||
			(pendingProjectionRef.current === null &&
				pendingTextRef.current !== null),
		[getIsBackedUp],
	);

	/**
	 * The history hook has projected a recovered local draft. It is UNSAVED — the
	 * server has never seen it — so it must be reported dirty and its storage
	 * copy kept until a write actually succeeds. Treating it as flushed lost the
	 * draft on the next open: cleared from storage, never sent.
	 */
	const adoptRecoveredDraft = useCallback(
		(markdown: string, projectionId: string) => {
			setWordCount(readTextFacts(markdown).wordCount);
			pendingTextRef.current = new TextSnapshot(markdown);
			recoveredRef.current = null;
			setPending({ id: projectionId, kind: "draft", markdown });
			setSyncStatus("unsynced");
		},
		[setPending],
	);

	// Idle re-hydrate when remote write arrives (G7.4 origin/updatedAt guard)
	useEffect(() => {
		if (!enabled || !documentId || serverMarkdown === undefined) return;
		if (!hasSeededRef.current) return;
		const editorRef = getEditorHandleRef.current();
		if (!editorRef) return;
		if (serverUpdatedAt === undefined) return;

		if (lastHandledServerUpdatedAtRef.current === serverUpdatedAt) return;

		const isRemote = isRemoteServerUpdate(
			serverUpdatedAt,
			lastWrittenUpdatedAtRef.current,
			expectedUpdatedAtRef.current,
		);

		if (!isRemote) {
			lastHandledServerUpdatedAtRef.current = serverUpdatedAt;
			return;
		}

		// Don't re-seed (clobber local text) while the writer is focused OR while
		// there are unsaved local edits not yet flushed to the server. `isFocused()`
		// alone is insufficient: briefly clicking a panel/header blurs the editor, so
		// a remote write landing in that window would otherwise overwrite the typed-
		// but-unflushed text. `pendingTextRef` is null only after a successful
		// flush, so it's the precise "no unsaved local edits" signal.
		// Don't re-seed over keystrokes the undo tree has not captured. This asks
		// the history hook rather than checking `pendingTextRef`: that ref
		// stays dirty until a projection completes (R2), so using it here would
		// deadlock — the thing that clears it is the thing it would be blocking.
		if (getHasPendingDraft?.()) {
			expectedUpdatedAtRef.current = serverUpdatedAt;
			return;
		}

		// Projection is the history hook's job — it owns the DAG, and editor text,
		// grouping controller and pointer have to move together (R3). This hook
		// used to seed on its own, which is how the pointer and the visible text
		// drifted apart. If it defers, the revision is NOT marked handled.
		if (reconcileRemote) {
			if (!reconcileRemote()) {
				expectedUpdatedAtRef.current = serverUpdatedAt;
				return;
			}
			lastHandledServerUpdatedAtRef.current = serverUpdatedAt;
			return;
		}

		editorRef.seed(serverMarkdown, { programmatic: true });
		setWordCount(readTextFacts(serverMarkdown).wordCount);
		expectedUpdatedAtRef.current = serverUpdatedAt;
		lastWrittenUpdatedAtRef.current = serverUpdatedAt;
		lastHandledServerUpdatedAtRef.current = serverUpdatedAt;
		lastFlushedMarkdownRef.current = serverMarkdown;
		clearDraft(documentId);
		setSyncStatus("saved");
	}, [
		enabled,
		documentId,
		getHasPendingDraft,
		reconcileRemote,
		serverMarkdown,
		serverUpdatedAt,
	]);

	/**
	 * The history hook has just projected remote state into the editor. Accept it
	 * as the new baseline — otherwise the next flush would push the projected
	 * text back up as though the writer had typed it — and only now retire the
	 * dirty draft, since something has finally replaced it. Revision 0 says that
	 * the screen shows only the head, so any draft ahead of it is new again.
	 */
	const acceptRemoteProjection = useCallback(
		(
			markdown: string,
			serverRevisionUpdatedAt: number,
			resolvedProjectionId?: string,
		) => {
			setWordCount(readTextFacts(markdown).wordCount);
			recoveredRef.current = null;
			observeServerRevision(serverRevisionUpdatedAt, markdown);
			if (serverRevisionUpdatedAt === 0) {
				projectedBaselineUpdatedAtRef.current = 0;
			}
			// This projection RESOLVES the transition it names — the server refused
			// that move and this is the state it kept instead. Without saying so,
			// the pane showed the server's head while the document stayed unsynced
			// and storage still held the refused target.
			if (resolvedProjectionId !== undefined) {
				// The server refused that transition and kept this state instead,
				// which resolves it whatever kind it was.
				retirePending(resolvedProjectionId, ["draft", "commit", "pointer"]);
				return;
			}
			// Anything else pending is work the server has not answered; remote
			// text cannot speak for it.
			if (pendingProjectionRef.current !== null) return;
			pendingTextRef.current = null;
			if (documentId) clearDraft(documentId);
			setSyncStatus("saved");
		},
		[documentId, observeServerRevision, retirePending],
	);

	useEffect(() => {
		return () => {
			debouncedSave.cancel();
			if (pendingProjectionRef.current?.kind === "draft") {
				void flushRef.current();
			}
		};
	}, [debouncedSave]);

	useEffect(() => {
		function onBeforeUnload(e: BeforeUnloadEvent) {
			getEditorHandleRef.current()?.reportLastEdit?.();
			if (pendingTextRef.current !== null || flushInFlightRef.current) {
				e.preventDefault();
				e.returnValue = "";
			}
		}
		window.addEventListener("beforeunload", onBeforeUnload);
		return () => window.removeEventListener("beforeunload", onBeforeUnload);
	}, []);

	return {
		wordCount,
		syncStatus,
		draftConflict,
		handleEditorChange,
		flushSync,
		flushMarkdown,
		getCurrentMarkdown,
		acceptRemoteProjection,
		getBaselineUpdatedAt,
		recoveryReady,
		getRecoveredDraft,
		getKeptDrafts,
		keepRecoveredDraft,
		settleKeptDraft,
		reportDraftConflict: setDraftConflict,
		dismissDraftConflict,
		adoptRecoveredDraft,
		markLocalProjectionPending,
		settleLocalProjection,
		getPendingProjectionId,
		getIsBackedUp,
		hasUnstoredWork,
	};
}
