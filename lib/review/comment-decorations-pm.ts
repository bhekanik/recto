import type { Node as PMNode } from "@milkdown/prose/model";
import {
	Plugin,
	PluginKey,
	type EditorState as PMEditorState,
} from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import { allOccurrences } from "./anchor";
import { dispatchOpenComment } from "./summon";

export type CommentMark = {
	commentId: string;
	quote: string;
	occurrence: number;
	matchCount: number;
	resolved: boolean;
};

export const commentPluginKey = new PluginKey<DecorationSet>("RECTO_COMMENTS");
export const setCommentMeta = "recto-set-comments";

type BlockCompact = {
	compact: string;
	relPositions: Int32Array;
};

type CommentStateMeta = {
	doc: PMNode;
	marks: readonly CommentMark[];
	allPlaced: boolean;
};

type DesiredDecoration = {
	commentId: string;
	from: number;
	to: number;
	resolved: boolean;
};

const blockCompactCache = new WeakMap<PMNode, BlockCompact>();
const stateMeta = new WeakMap<PMEditorState, CommentStateMeta>();

function isWhitespaceCode(code: number, text: string, index: number): boolean {
	if (code === 32 || (code >= 9 && code <= 13)) return true;
	if (code < 128) return false;
	return /\s/.test(text[index] ?? "");
}

function compactOfBlock(block: PMNode): BlockCompact {
	const cached = blockCompactCache.get(block);
	if (cached) return cached;
	const parts: string[] = [];
	const rel = new Int32Array(block.nodeSize);
	let len = 0;
	const scanText = (value: string, base: number) => {
		let runStart = -1;
		for (let i = 0; i < value.length; i += 1) {
			const code = value.charCodeAt(i);
			if (isWhitespaceCode(code, value, i)) {
				if (runStart >= 0) {
					parts.push(value.slice(runStart, i));
					runStart = -1;
				}
			} else {
				if (runStart < 0) runStart = i;
				rel[len] = base + i;
				len += 1;
			}
		}
		if (runStart >= 0) parts.push(value.slice(runStart));
	};
	if (block.isText && block.text) {
		scanText(block.text, 0);
	} else {
		block.descendants((node, pos) => {
			if (!node.isText || !node.text) return;
			scanText(node.text, pos + 1);
		});
	}
	const result: BlockCompact = {
		compact: parts.join(""),
		relPositions: rel.subarray(0, len),
	};
	blockCompactCache.set(block, result);
	return result;
}

function sameMarks(
	a: readonly CommentMark[],
	b: readonly CommentMark[],
): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		const left = a[i];
		const right = b[i];
		if (
			!left ||
			!right ||
			left.commentId !== right.commentId ||
			left.quote !== right.quote ||
			left.occurrence !== right.occurrence ||
			left.matchCount !== right.matchCount ||
			left.resolved !== right.resolved
		) {
			return false;
		}
	}
	return true;
}

function existingMatchesDesired(
	set: DecorationSet,
	desired: readonly DesiredDecoration[],
): boolean {
	const existing = set.find();
	if (existing.length !== desired.length) return false;
	if (desired.length === 0) return true;
	const byId = new Map<string, Decoration>();
	for (const deco of existing) {
		const spec = deco.spec as
			| { commentId?: string; resolved?: boolean }
			| undefined;
		if (!spec?.commentId) return false;
		byId.set(spec.commentId, deco);
	}
	if (byId.size !== desired.length) return false;
	for (const item of desired) {
		const deco = byId.get(item.commentId);
		const spec = deco?.spec as { resolved?: boolean } | undefined;
		if (
			!deco ||
			deco.from !== item.from ||
			deco.to !== item.to ||
			spec?.resolved !== item.resolved
		) {
			return false;
		}
	}
	return true;
}

function findBlockForOffset(
	blockCompactStarts: Int32Array,
	blockCount: number,
	offset: number,
): number {
	let lo = 0;
	let hi = blockCount - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const start = blockCompactStarts[mid] ?? 0;
		const end = blockCompactStarts[mid + 1] ?? 0;
		if (offset < start) hi = mid - 1;
		else if (offset >= end) lo = mid + 1;
		else return mid;
	}
	return -1;
}

function buildDecorations(
	doc: PMNode,
	marks: readonly CommentMark[],
	existing?: DecorationSet,
): { set: DecorationSet; allPlaced: boolean } {
	if (marks.length === 0) return { set: DecorationSet.empty, allPlaced: true };

	const childCount = doc.childCount;
	const blocks = new Array<BlockCompact>(childCount);
	const parts = new Array<string>(childCount);
	const blockDocStarts = new Int32Array(childCount);
	const blockCompactStarts = new Int32Array(childCount + 1);
	let docPos = 0;
	let compactLen = 0;
	for (let i = 0; i < childCount; i += 1) {
		const child = doc.child(i);
		const block = compactOfBlock(child);
		blocks[i] = block;
		parts[i] = block.compact;
		blockDocStarts[i] = docPos;
		blockCompactStarts[i] = compactLen;
		docPos += child.nodeSize;
		compactLen += block.compact.length;
	}
	blockCompactStarts[childCount] = compactLen;
	const text = parts.join("");

	const posAt = (offset: number): number | undefined => {
		const idx = findBlockForOffset(blockCompactStarts, childCount, offset);
		if (idx < 0) return undefined;
		const block = blocks[idx];
		const base = blockDocStarts[idx];
		const start = blockCompactStarts[idx];
		if (!block || base === undefined || start === undefined) return undefined;
		const rel = block.relPositions[offset - start];
		return rel === undefined ? undefined : base + rel;
	};

	const occurrencesByQuote = new Map<string, number[]>();
	const desired: DesiredDecoration[] = [];
	for (const mark of marks) {
		const quote = mark.quote.replace(/\s/g, "");
		if (!quote) continue;
		let matches = occurrencesByQuote.get(quote);
		if (!matches) {
			matches = allOccurrences(text, quote);
			occurrencesByQuote.set(quote, matches);
		}
		const offset = matches[mark.occurrence];
		if (matches.length !== mark.matchCount || offset === undefined) continue;
		const from = posAt(offset);
		const last = posAt(offset + quote.length - 1);
		if (from === undefined || last === undefined) continue;
		desired.push({
			commentId: mark.commentId,
			from,
			to: last + 1,
			resolved: mark.resolved,
		});
	}

	if (existing && existingMatchesDesired(existing, desired)) {
		return {
			set: existing,
			allPlaced: desired.length === marks.length,
		};
	}

	const decorations = desired.map((item) =>
		Decoration.inline(
			item.from,
			item.to,
			{
				class: item.resolved
					? "recto-comment-mark recto-comment-mark--resolved"
					: "recto-comment-mark",
				"data-comment-id": item.commentId,
			},
			{ commentId: item.commentId, resolved: item.resolved },
		),
	);
	return {
		set: DecorationSet.create(doc, decorations),
		allPlaced: desired.length === marks.length,
	};
}

export function commentPlugin(): Plugin<DecorationSet> {
	return new Plugin<DecorationSet>({
		key: commentPluginKey,
		state: {
			init(_config, state) {
				stateMeta.set(state, {
					doc: state.doc,
					marks: [],
					allPlaced: true,
				});
				return DecorationSet.empty;
			},
			apply(tr, old, oldState, newState) {
				const prev = stateMeta.get(oldState);
				const marks = tr.getMeta(setCommentMeta) as CommentMark[] | undefined;
				const mapped = tr.docChanged ? old.map(tr.mapping, tr.doc) : old;
				if (!marks) {
					if (prev) stateMeta.set(newState, prev);
					return mapped;
				}
				if (
					prev &&
					prev.doc === tr.doc &&
					prev.allPlaced &&
					sameMarks(marks, prev.marks)
				) {
					stateMeta.set(newState, prev);
					return mapped;
				}
				const built = buildDecorations(tr.doc, marks, mapped);
				stateMeta.set(newState, {
					doc: tr.doc,
					marks,
					allPlaced: built.allPlaced,
				});
				return built.set;
			},
		},
		props: {
			decorations(state) {
				return commentPluginKey.getState(state);
			},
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
