"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

import type { CommentDraft } from "@/components/review/comments-panel";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { SELECTION_NOT_FOUND } from "@/lib/editor/handle";
import { bodyOf } from "@/lib/markdown/frontmatter";
import { readTree } from "@/lib/markdown/parse";
import { readVisible } from "@/lib/markdown/visible-text";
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

/**
 * Comments (plan 010 Phase B). Owns the comment panel/draft/focused-comment state,
 * the comment query → anchor relocation → `dispatchSetComments` highlight pipeline
 * (debounced off the typing hot path), the selection→draft capture, and the
 * editor→panel open-comment wiring. Reads comments only — never rebinds the
 * editor's document value.
 */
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
	// A comment to scroll into view + flash in the panel, set when its editor
	// highlight is clicked (editor→panel). The panel clears it after the flash.
	const [focusedCommentId, setFocusedCommentId] = useState<string | null>(null);

	// Read comments for the active doc (reader only — never rebinds the editor's
	// document value). Keep the out-of-tree selection toolbar's "comment" button in
	// sync with whether commenting is available on the active doc.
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

	// Locate each comment's anchor in the live canonical markdown and push the
	// resulting highlights to the active pane's editors. Orphaned comments (anchor
	// lost → locateAnchor returns null) carry no highlight but still render in the
	// panel. Debounced off the typing hot path; re-derived from the live editor text.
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
		const cm: CommentHighlight[] = [];
		const pm: CommentMark[] = [];
		let shown: ReturnType<typeof readVisible> | undefined;
		let visibleText: string | undefined;
		for (const c of comments) {
			// Only top-level comments carry a highlight (replies share the thread).
			if (c.threadParentId) continue;
			const anchor = c.anchor;
			const range = locateAnchor(markdown, anchor);
			if (!range) continue; // orphaned — no highlight
			cm.push({
				commentId: c._id,
				from: range.from,
				to: range.to,
				resolved: c.resolved,
			});
			shown ??= readVisible(
				markdown,
				markdown,
				bodyOf(readTree(markdown), markdown),
			);
			visibleText ??= shown.text.replace(/\s/g, "");
			const start = shown.places.findIndex(({ to }) => to > range.from);
			const end = shown.places.findLastIndex(({ from }) => from < range.to) + 1;
			if (start < 0 || end <= start) continue;
			const quote = shown.text.slice(start, end).trim();
			const matches = allOccurrences(visibleText, quote.replace(/\s/g, ""));
			const offset = shown.text.slice(0, start).replace(/\s/g, "").length;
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
		dispatchSetComments({ cm, pm });
	}, [activeSurface, getActiveMarkdown]);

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
