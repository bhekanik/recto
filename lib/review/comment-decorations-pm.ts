import type { Node as PMNode } from "@milkdown/prose/model";
import { Plugin, PluginKey } from "@milkdown/prose/state";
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

const blockCompactCache = new WeakMap<PMNode, BlockCompact>();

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

function matchesDecorationRange(
	doc: PMNode,
	from: number,
	to: number,
	expected: string,
): boolean {
	if (from >= to || !expected) return false;
	let matched = 0;
	let ok = true;
	let sawStart = false;
	let sawEnd = false;
	doc.nodesBetween(from, to, (node, pos) => {
		if (!ok) return false;
		if (!node.isText || !node.text) return;
		const start = Math.max(0, from - pos);
		const end = Math.min(node.text.length, to - pos);
		if (start >= end) return;
		const value = node.text;
		if (pos + start === from) {
			sawStart = true;
			if (isWhitespaceCode(value.charCodeAt(start), value, start)) {
				ok = false;
				return false;
			}
		}
		if (pos + end === to) {
			sawEnd = true;
			if (isWhitespaceCode(value.charCodeAt(end - 1), value, end - 1)) {
				ok = false;
				return false;
			}
		}
		for (let i = start; i < end; i += 1) {
			const code = value.charCodeAt(i);
			if (isWhitespaceCode(code, value, i)) continue;
			if (matched >= expected.length || expected.charCodeAt(matched) !== code) {
				ok = false;
				return false;
			}
			matched += 1;
		}
	});
	return ok && sawStart && sawEnd && matched === expected.length;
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

function decorationsStillMatch(
	doc: PMNode,
	set: DecorationSet,
	marks: readonly CommentMark[],
): boolean {
	const existing = set.find();
	if (existing.length !== marks.length) return false;
	const byId = new Map<string, Decoration>();
	for (const deco of existing) {
		const id = (deco.spec as { commentId?: string } | undefined)?.commentId;
		if (!id) return false;
		byId.set(id, deco);
	}
	if (byId.size !== marks.length) return false;
	for (const mark of marks) {
		const deco = byId.get(mark.commentId);
		const expected = mark.quote.replace(/\s/g, "");
		if (!deco || !matchesDecorationRange(doc, deco.from, deco.to, expected)) {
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
	const decorations: Decoration[] = [];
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
		decorations.push(
			Decoration.inline(
				from,
				last + 1,
				{
					class: mark.resolved
						? "recto-comment-mark recto-comment-mark--resolved"
						: "recto-comment-mark",
					"data-comment-id": mark.commentId,
				},
				{ commentId: mark.commentId },
			),
		);
	}
	return {
		set: DecorationSet.create(doc, decorations),
		allPlaced: decorations.length === marks.length,
	};
}

export function commentPlugin(): Plugin<DecorationSet> {
	let lastMarks: readonly CommentMark[] | null = null;
	let lastAllPlaced = false;
	return new Plugin<DecorationSet>({
		key: commentPluginKey,
		state: {
			init: () => {
				lastMarks = null;
				lastAllPlaced = false;
				return DecorationSet.empty;
			},
			apply(tr, old) {
				const marks = tr.getMeta(setCommentMeta) as CommentMark[] | undefined;
				if (marks) {
					const mapped = tr.docChanged ? old.map(tr.mapping, tr.doc) : old;
					if (
						lastMarks !== null &&
						lastAllPlaced &&
						sameMarks(marks, lastMarks) &&
						decorationsStillMatch(tr.doc, mapped, marks)
					) {
						return mapped;
					}
					const built = buildDecorations(tr.doc, marks);
					lastMarks = marks;
					lastAllPlaced = built.allPlaced;
					return built.set;
				}
				return old.map(tr.mapping, tr.doc);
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
