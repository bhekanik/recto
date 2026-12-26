import { Fragment, type Node } from "@milkdown/prose/model";
import { EditorState, TextSelection } from "@milkdown/prose/state";
import { Transform } from "@milkdown/prose/transform";
import type { Parser } from "@milkdown/transformer";
import type { Nodes } from "mdast";

import { normalizeMarkdown } from "@/lib/markdown";
import { rangeOf } from "@/lib/markdown/cut-marks";
import { bodyOf } from "@/lib/markdown/frontmatter";
import { asideFromTrees, readTree } from "@/lib/markdown/parse";

type Span = readonly [first: number, last: number];
type SpanIn = (depth: 0 | 1, written: readonly Nodes[]) => Span | null;
type Cutout = { doc: Node; shift: number; from: number; to: number };

export type Marked = { doc: Node; at: number; size: number };

export type Passage = { state: EditorState; markdown: string; at: number };

const LISTS = new Set(["bullet_list", "ordered_list"]);

function childrenIn(node: Node, [first, last]: Span): Fragment {
	return Fragment.from(
		Array.from({ length: last - first + 1 }, (_, at) => node.child(first + at)),
	);
}

/** Whether two blocks hold the same, whatever the numbers and gaps of a list. */
function isSameText(one: Node, other: Node): boolean {
	const [list, twin] = [one.firstChild, other.firstChild];
	return list?.childCount === 1 && LISTS.has(list.type.name)
		? list.type === twin?.type &&
				one.childCount === other.childCount &&
				twin.childCount === 1 &&
				list.child(0).content.eq(twin.child(0).content)
		: one.content.eq(other.content);
}

/**
 * The blocks of `doc` that `spanIn` names, or the items when they are all in
 * one list, as a document of their own, with their place in `markdown`. Null
 * when the blocks of the two do not pair up.
 */
function cutoutOf(doc: Node, markdown: string, spanIn: SpanIn): Cutout | null {
	const { children } = bodyOf(readTree(markdown), markdown);
	const span = spanIn(0, children);
	if (!span || children.length !== doc.childCount) return null;
	const [first, last] = span;
	const [written, end] = [children[first], children[last]];
	if (!written || !end) return null;
	const start = doc.resolve(0).posAtIndex(first);
	const block = doc.child(first);
	const items = written.type === "list" ? written.children : [];
	const isList =
		first === last &&
		LISTS.has(block.type.name) &&
		items.length === block.childCount;
	const inner = isList ? spanIn(1, items) : null;
	const [firstItem, lastItem] = [
		items[inner?.[0] ?? -1],
		items[inner?.[1] ?? -1],
	];
	if (!inner || !firstItem || !lastItem)
		return {
			doc: doc.type.create(null, childrenIn(doc, span)),
			shift: start,
			from: rangeOf(written).from,
			to: rangeOf(end).to,
		};
	const { order } = block.attrs;
	const attrs = order === undefined ? {} : { order: order + inner[0] };
	const list = block.type.create(
		{ ...block.attrs, ...attrs },
		childrenIn(block, inner),
	);
	return {
		doc: doc.type.create(null, list),
		shift: doc.resolve(start + 1).posAtIndex(inner[0]) - 1,
		from: rangeOf(firstItem).from,
		to: rangeOf(lastItem).to,
	};
}

/**
 * The blocks or list items that hold the selection, as a state of their own,
 * so a question about them needs no read of the whole draft. Null unless
 * `write` gives back what `markdown` holds there, in one form or another.
 */
export function passageAround(
	{ doc, selection }: EditorState,
	markdown: string,
	write: (doc: Node) => string,
): Passage | null {
	if (!(selection instanceof TextSelection)) return null;
	const { $from, $to, anchor, head } = selection;
	const cutout = cutoutOf(doc, markdown, (depth) => [
		$from.index(depth),
		$to.index(depth),
	]);
	if (!cutout) return null;
	const { shift, from, to } = cutout;
	const text = `${markdown.slice(from, to)}\n`;
	const isSame = asideFromTrees(() => {
		const written = write(cutout.doc);
		return (
			written === text || normalizeMarkdown(written) === normalizeMarkdown(text)
		);
	});
	if (!isSame) return null;
	const place = TextSelection.create(cutout.doc, anchor - shift, head - shift);
	return {
		state: EditorState.create({ doc: cutout.doc, selection: place }),
		markdown: text,
		at: from,
	};
}

/**
 * Where an offset of `markdown` is in `doc`, read from the block or list item
 * that holds it. Null unless `parse` gives that part back exactly as `doc`
 * holds it, with and without the mark at the offset.
 */
export function placeInPassage(
	doc: Node,
	markdown: string,
	offset: number,
	parse: Parser,
	mark: (markdown: string, offset: number) => Marked | null,
): number | null {
	const cutout = cutoutOf(doc, markdown, (_, written) => {
		const index = written.findIndex((node) => {
			const { from, to } = rangeOf(node);
			return from <= offset && offset <= to;
		});
		return index === -1 ? null : [index, index];
	});
	if (!cutout) return null;
	const { shift, from, to } = cutout;
	const text = markdown.slice(from, to);
	const marked = mark(text, offset - from);
	const alone = parse(text);
	if (!marked || !isSameText(alone, cutout.doc)) return null;
	const { doc: shown, at, size } = marked;
	const { content } = new Transform(shown).delete(at, at + size).doc;
	return content.eq(alone.content) ? at + shift : null;
}
