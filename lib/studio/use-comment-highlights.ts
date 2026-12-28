"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

import type { CommentDraft } from "@/components/review/comments-panel";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { SELECTION_NOT_FOUND } from "@/lib/editor/handle";
import { bodyOf } from "@/lib/markdown/frontmatter";
import { readTree } from "@/lib/markdown/parse";
import {
	readVisibleOffsets,
	type VisibleOffsets,
} from "@/lib/markdown/visible-text";
import type { Mode } from "@/lib/modes/types";
import {
	allOccurrences,
	type CommentAnchor,
	createAnchor,
	locateAnchor,
} from "@/lib/review/anchor";
import type { CommentHighlight } from "@/lib/review/comment-decorations-cm";
import type { CommentMark } from "@/lib/review/comment-decorations-pm";
import {
	ADD_COMMENT_SUMMON_EVENT,
	commentingFlag,
	dispatchSetComments,
	subscribeOpenComment,
} from "@/lib/review/summon";
import { useAccessQuery } from "@/lib/review/use-access-query";
import { toast } from "@/lib/ui/toast";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";

type UseCommentHighlightsArgs = {
	activeDocId: Id<"documents"> | null;
	workspace: WorkspaceState | null;
	registry: DocumentModelRegistry;
	activeMode: Mode;
	/** Whether commenting is available on the active doc (≥ commenter access). */
	canComment: boolean;
	/** Live canonical markdown of the active doc (handle, falling back to sync). */
	getActiveMarkdown: () => string;
	/** Synced markdown — the change SIGNAL that re-derives highlights on edits. */
	syncedMarkdown: string;
	openComments: () => void;
};

export type UseCommentHighlightsResult = {
	commentDraft: CommentDraft | null;
	setCommentDraft: React.Dispatch<React.SetStateAction<CommentDraft | null>>;
	focusedCommentId: string | null;
	setFocusedCommentId: React.Dispatch<React.SetStateAction<string | null>>;
	jumpToComment: (anchor: CommentAnchor) => void;
	summonAddComment: () => void;
};

type VisibleIndex = {
	compact: string;
	nonSpaceBefore: Int32Array;
};

type CachedVisible = {
	markdown: string;
	shown: VisibleOffsets;
	index: VisibleIndex;
};

let lastVisible: CachedVisible | null = null;

function isSpace(text: string, index: number): boolean {
	const code = text.charCodeAt(index);
	if (code === 32 || (code >= 9 && code <= 13)) return true;
	if (code < 128) return false;
	return /\s/.test(text[index] ?? "");
}

function indexVisibleText(text: string): VisibleIndex {
	const len = text.length;
	const nonSpaceBefore = new Int32Array(len + 1);
	const parts: string[] = [];
	let count = 0;
	let chunkStart = -1;
	for (let i = 0; i < len; i += 1) {
		nonSpaceBefore[i] = count;
		if (isSpace(text, i)) {
			if (chunkStart >= 0) {
				parts.push(text.slice(chunkStart, i));
				chunkStart = -1;
			}
		} else {
			if (chunkStart < 0) chunkStart = i;
			count += 1;
		}
	}
	nonSpaceBefore[len] = count;
	if (chunkStart >= 0) parts.push(text.slice(chunkStart, len));
	return { compact: parts.join(""), nonSpaceBefore };
}

function cachedVisibleFor(markdown: string): CachedVisible {
	if (lastVisible?.markdown === markdown) return lastVisible;
	const shown = readVisibleOffsets(
		markdown,
		markdown,
		bodyOf(readTree(markdown), markdown),
	);
	const index = indexVisibleText(shown.text);
	lastVisible = { markdown, shown, index };
	return lastVisible;
}

function firstPlaceEndingAfter(
	tos: Int32Array,
	length: number,
	offset: number,
): number {
	let lo = 0;
	let hi = length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if ((tos[mid] ?? 0) > offset) hi = mid;
		else lo = mid + 1;
	}
	return lo < length ? lo : -1;
}

function lastPlaceStartingBefore(
	froms: Int32Array,
	length: number,
	offset: number,
): number {
	let lo = 0;
	let hi = length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if ((froms[mid] ?? 0) < offset) lo = mid + 1;
		else hi = mid;
	}
	return lo - 1;
}

export type HighlightableComment = {
	_id: string;
	threadParentId?: string;
	anchor: CommentAnchor;
	resolved: boolean;
};

export function computeCommentHighlights(
	markdown: string,
	comments: readonly HighlightableComment[],
	includePm: boolean,
): { cm: CommentHighlight[]; pm: CommentMark[] } {
	const cm: CommentHighlight[] = [];
	const pm: CommentMark[] = [];
	const rawOccurrences = new Map<string, number[]>();
	let visible: CachedVisible | undefined;
	let occurrencesByQuote: Map<string, number[]> | undefined;
	for (const c of comments) {
		if (c.threadParentId) continue;
		const range = locateAnchor(markdown, c.anchor, rawOccurrences);
		if (!range) continue;
		cm.push({
			commentId: c._id,
			from: range.from,
			to: range.to,
			resolved: c.resolved,
		});
		if (!includePm) continue;
		visible ??= cachedVisibleFor(markdown);
		occurrencesByQuote ??= new Map();
		const { shown, index: visibleIndex } = visible;
		const start = firstPlaceEndingAfter(shown.tos, shown.length, range.from);
		const end =
			lastPlaceStartingBefore(shown.froms, shown.length, range.to) + 1;
		if (start < 0 || end <= start) continue;
		const quote = shown.text.slice(start, end).trim();
		const compactQuote = quote.replace(/\s/g, "");
		if (!compactQuote) continue;
		let matches = occurrencesByQuote.get(compactQuote);
		if (!matches) {
			matches = allOccurrences(visibleIndex.compact, compactQuote);
			occurrencesByQuote.set(compactQuote, matches);
		}
		const offset = visibleIndex.nonSpaceBefore[start] ?? -1;
		const occurrence = matches.indexOf(offset);
		if (occurrence < 0) continue;
		pm.push({
			commentId: c._id,
			quote,
			occurrence,
			matchCount: matches.length,
			resolved: c.resolved,
		});
	}
	return { cm, pm };
}

export function useCommentHighlights({
	activeDocId,
	workspace,
	registry,
	activeMode,
	canComment,
	getActiveMarkdown,
	syncedMarkdown,
	openComments,
}: UseCommentHighlightsArgs): UseCommentHighlightsResult {
	const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
	const [focusedCommentId, setFocusedCommentId] = useState<string | null>(null);

	useEffect(() => {
		commentingFlag.set(canComment);
	}, [canComment]);

	const { data: activeComments } = useAccessQuery(
		api.review.listComments,
		activeDocId && canComment ? { documentId: activeDocId } : "skip",
	);
	const activeCommentsRef = useRef(activeComments);
	activeCommentsRef.current = activeComments;

	const activePaneId = workspace?.activePaneId;
	const activeSurface = `${activePaneId}:${activeDocId}:${activeMode}`;
	const clearedSurfaceRef = useRef<string | null>(null);
	const previousSurfaceRef = useRef(activeSurface);

	const pushCommentHighlights = useCallback(() => {
		const comments = activeCommentsRef.current;
		if (!comments?.length) {
			if (clearedSurfaceRef.current === activeSurface) return;
			clearedSurfaceRef.current = activeSurface;
			dispatchSetComments({ cm: [], pm: [] });
			return;
		}
		clearedSurfaceRef.current = null;
		const markdown = getActiveMarkdown();
		dispatchSetComments(
			computeCommentHighlights(markdown, comments, activeMode === "rich"),
		);
	}, [activeMode, activeSurface, getActiveMarkdown]);

	const pushWhenSettled = () => {
		const handle =
			activeDocId && activePaneId
				? registry.getPrimaryHandle(activeDocId, activePaneId)
				: null;
		if (activeCommentsRef.current?.length && handle?.hasUnreportedEdit?.())
			debouncedPushComments();
		else pushCommentHighlights();
	};
	const debouncedPushComments = useDebouncedCallback(pushWhenSettled, 250);

	// biome-ignore lint/correctness/useExhaustiveDependencies: text and query changes schedule a fresh read, and surface changes refresh at once
	useEffect(() => {
		if (previousSurfaceRef.current !== activeSurface) {
			previousSurfaceRef.current = activeSurface;
			debouncedPushComments.cancel();
			pushWhenSettled();
		} else {
			debouncedPushComments();
		}
	}, [activeComments, syncedMarkdown, activeSurface, debouncedPushComments]);

	// Bring a comment's anchor into view, with the caret at its start.
	const jumpToComment = useCallback(
		(anchor: CommentAnchor) => {
			if (!activeDocId || !workspace) return;
			const handle = registry.getPrimaryHandle(
				activeDocId,
				workspace.activePaneId,
			);
			if (!handle) return;
			const md = handle.getCanonicalMarkdown();
			const range = locateAnchor(md, anchor);
			if (!range) return; // orphaned — nothing to scroll to
			handle.showRange?.(range.from, range.from);
			handle.focus();
		},
		[activeDocId, workspace, registry],
	);

	// Capture the active editor's selection into a comment draft + open the panel.
	// Preview has no editable selection.
	const summonAddComment = useCallback(() => {
		if (!canComment || !activeDocId || !workspace) return;
		const mode = activeMode;
		if (mode === "preview") {
			openComments();
			toast(
				"Preview is read-only. Switch to Rich text, Markdown or Vim, select some text, then add a comment.",
				"info",
			);
			return;
		}
		const handle = registry.getPrimaryHandle(
			activeDocId,
			workspace.activePaneId,
		);
		if (!handle) return;
		const md = handle.getCanonicalMarkdown();

		const caret = handle.exportCaret();
		const isSelected = caret.anchor !== caret.head;
		const selection = isSelected ? handle.getMarkdownSelection?.() : null;
		if (isSelected && !selection) {
			toast(SELECTION_NOT_FOUND, "info");
			return;
		}
		const anchor = selection && createAnchor(md, selection.from, selection.to);

		if (!anchor?.quote.trim()) {
			openComments();
			toast("Select some text first, then add a comment.", "info");
			return;
		}
		setCommentDraft({ anchor });
		openComments();
	}, [canComment, activeDocId, workspace, activeMode, registry, openComments]);

	useEffect(() => {
		const onSummon = () => summonAddComment();
		window.addEventListener(ADD_COMMENT_SUMMON_EVENT, onSummon);
		return () => window.removeEventListener(ADD_COMMENT_SUMMON_EVENT, onSummon);
	}, [summonAddComment]);

	// Clicking a comment highlight in either editor (editor→panel) opens the panel
	// and focuses that comment so the panel can scroll + flash it. Gated on
	// canComment so a non-commenter's click is a harmless no-op (the panel is
	// only rendered when canComment anyway).
	useEffect(() => {
		if (!canComment) return;
		return subscribeOpenComment((commentId) => {
			openComments();
			setFocusedCommentId(commentId);
		});
	}, [canComment, openComments]);

	return {
		commentDraft,
		setCommentDraft,
		focusedCommentId,
		setFocusedCommentId,
		jumpToComment,
		summonAddComment,
	};
}
