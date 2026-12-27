import type { Node as PMNode } from "@milkdown/prose/model";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import { allOccurrences } from "@/lib/review/anchor";
import { dispatchOpenComment } from "@/lib/review/summon";

export type CommentMark = {
	commentId: string;
	quote: string;
	occurrence: number;
	matchCount: number;
	resolved: boolean;
};

export const commentPluginKey = new PluginKey<DecorationSet>("RECTO_COMMENTS");
/** Transaction meta key carrying a fresh `CommentMark[]` for the rich editor. */
export const setCommentMeta = "recto-set-comments";

function buildDecorations(doc: PMNode, marks: CommentMark[]): DecorationSet {
	if (marks.length === 0) return DecorationSet.empty;

	let text = "";
	const positions: number[] = [];
	doc.descendants((node, pos) => {
		if (!node.isText || !node.text) return;
		for (const { index, 0: character } of node.text.matchAll(/\S/g)) {
			text += character;
			positions.push(pos + index);
		}
	});

	const decorations: Decoration[] = [];
	for (const mark of marks) {
		const quote = mark.quote.replace(/\s/g, "");
		const matches = allOccurrences(text, quote);
		const offset = matches[mark.occurrence];
		if (matches.length !== mark.matchCount || offset === undefined) continue;
		const from = positions[offset];
		const last = positions[offset + quote.length - 1];
		if (from === undefined || last === undefined) continue;
		decorations.push(
			Decoration.inline(from, last + 1, {
				class: mark.resolved
					? "recto-comment-mark recto-comment-mark--resolved"
					: "recto-comment-mark",
				"data-comment-id": mark.commentId,
			}),
		);
	}
	return DecorationSet.create(doc, decorations);
}

/**
 * Display-only comment highlights for the rich (ProseMirror) surface. Holds a
 * DecorationSet in plugin state; a fresh `CommentMark[]` arrives via tr meta and
 * rebuilds it, otherwise the set re-maps through the transaction so highlights
 * survive edits. Never edits the document, history, or selection.
 */
export function commentPlugin(): Plugin<DecorationSet> {
	return new Plugin<DecorationSet>({
		key: commentPluginKey,
		state: {
			init: () => DecorationSet.empty,
			apply(tr, old) {
				const marks = tr.getMeta(setCommentMeta) as CommentMark[] | undefined;
				if (marks) return buildDecorations(tr.doc, marks);
				return old.map(tr.mapping, tr.doc);
			},
		},
		props: {
			decorations(state) {
				return commentPluginKey.getState(state);
			},
			// Clicking a highlight opens that comment in the panel (editor→panel, the
			// reverse of jumpToComment). We resolve the nearest [data-comment-id]
			// ancestor of the click target and dispatch a window event; returning false
			// lets ProseMirror place the caret / handle selection as normal, so editing
			// is never blocked. A non-highlight click resolves nothing and is a no-op.
			handleClick(_view, _pos, event) {
				const target = event.target as HTMLElement | null;
				const el = target?.closest?.("[data-comment-id]");
				const commentId = el?.getAttribute("data-comment-id");
				if (commentId) dispatchOpenComment(commentId);
				return false;
			},
		},
	});
}
