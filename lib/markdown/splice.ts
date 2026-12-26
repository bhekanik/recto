import type { Nodes, Root } from "mdast";

import { bodyOf } from "./frontmatter";
import { readTree } from "./parse";
import { charactersIn, codeFence, type MarkedShown } from "./visible-text";

type Range = { from: number; to: number };
type Side = "before" | "after";
type Edge = { at: number; text: string };
type Mark = Range & {
	content: Range;
	wrap: (content: string) => string;
};
type Edit = Range & { insert: string };
type Splice = {
	markdown: string;
	edits: [before: Edit, passage: Edit, after: Edit];
};

const ENDS_IN_SPACE = /[ \t]*(?:\\?\r?\n[ \t>]*)*$/;
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;

function rangeOf(node: Nodes): Range {
	return {
		from: node.position?.start.offset ?? 0,
		to: node.position?.end.offset ?? 0,
	};
}

function nodesAround(root: Readonly<Root>, offset: number): Nodes[] {
	const nodes: Nodes[] = [];
	let node: Nodes | undefined = root;
	while (node && "children" in node) {
		const children: Nodes[] = node.children;
		node = children.find((child) => {
			const { from, to } = rangeOf(child);
			return from < offset && offset < to;
		});
		if (node) nodes.push(node);
	}
	return nodes;
}

function codeOf(content: string): string {
	const runs = new Set<string>(content.match(/`+/g));
	let fence = "`";
	while (runs.has(fence)) fence += "`";
	const pad = /^`|`$|^ [\s\S]*[^ ][\s\S]* $/.test(content) ? " " : "";
	return fence + pad + content + pad + fence;
}

function markOf(node: Nodes, markdown: string): Mark | null {
	const { from, to } = rangeOf(node);
	const source = markdown.slice(from, to);
	if (node.type === "inlineCode") {
		const fence = codeFence(source);
		const content = { from: from + fence, to: to - fence };
		return { from, to, content, wrap: codeOf };
	}
	if (
		node.type !== "emphasis" &&
		node.type !== "strong" &&
		node.type !== "delete" &&
		node.type !== "link" &&
		node.type !== "linkReference"
	)
		return null;
	const [first, last] = [node.children[0], node.children.at(-1)];
	if (!first || !last) return null;
	const content = { from: rangeOf(first).from, to: rangeOf(last).to };
	let open = markdown.slice(from, content.from);
	let close = markdown.slice(content.to, to);
	if (node.type === "link" && open !== "[") {
		open = "[";
		close = `](<${node.url}>)`;
	}
	if (node.type === "linkReference" && node.referenceType !== "full")
		close = `][${node.label ?? node.identifier}]`;
	return { from, to, content, wrap: (text) => open + text + close };
}

function marksOf(nodes: readonly Nodes[], markdown: string): Mark[] {
	return nodes.flatMap((node) => markOf(node, markdown) ?? []);
}

function cut(
	markdown: string,
	marks: readonly Mark[],
	offset: number,
	side: Side,
): Edge {
	let at = offset;
	let text = "";
	let spaces = "";
	for (const { from, to, content, wrap } of marks.toReversed()) {
		if (side === "before") {
			if (at >= content.to) {
				at = to;
				continue;
			}
			const kept = markdown.slice(content.from, at) + text;
			const words = kept.replace(ENDS_IN_SPACE, "");
			spaces = kept.slice(words.length) + spaces;
			text = words && wrap(words);
			at = from;
		} else {
			if (at <= content.from) {
				at = from;
				continue;
			}
			const kept = text + markdown.slice(at, content.to);
			const words = kept.trimStart();
			spaces += kept.slice(0, kept.length - words.length);
			text = words && wrap(words);
			at = to;
		}
	}
	return { at, text: side === "before" ? text + spaces : spaces + text };
}

function sharedLength(one: string, other: string): number {
	let length = 0;
	while (length < one.length && one[length] === other[length]) length++;
	return length;
}

function joined(
	markdown: string,
	range: Range,
	before: Edge,
	insert: string,
	after: Edge,
): Splice {
	const reversed = (text: string) => [...text].reverse().join("");
	const head = sharedLength(before.text, markdown.slice(before.at, range.from));
	const tail = sharedLength(
		reversed(after.text),
		reversed(markdown.slice(range.to, after.at)),
	);
	return {
		markdown:
			markdown.slice(0, before.at) +
			before.text +
			insert +
			after.text +
			markdown.slice(after.at),
		edits: [
			{
				from: before.at + head,
				to: range.from,
				insert: before.text.slice(head),
			},
			{ ...range, insert },
			{
				from: range.to,
				to: after.at - tail,
				insert: after.text.slice(0, after.text.length - tail),
			},
		],
	};
}

function marksCutBy(markdown: string, range: Range) {
	const body = bodyOf(readTree(markdown), markdown);
	const first = nodesAround(body, range.from);
	const last = nodesAround(body, range.to);
	const start = first.findIndex((node, index) => node !== last[index]);
	const both = first.slice(0, start === -1 ? first.length : start);
	const shared = marksOf(both, markdown);
	const isInText = shared.every(
		({ content }) => range.to > content.from && range.from < content.to,
	);
	return {
		range: isInText
			? {
					from: Math.max(
						range.from,
						...shared.map((mark) => mark.content.from),
					),
					to: Math.min(range.to, ...shared.map((mark) => mark.content.to)),
				}
			: range,
		isInText,
		shared: shared.length,
		starts: marksOf(first, markdown),
		ends: marksOf(last, markdown),
	};
}

function isSoundSplice(
	markdown: string,
	range: Range,
	spliced: string,
	text: string,
	isInText: boolean,
): boolean {
	const isWide = [markdown.slice(range.from, range.to), text].some((part) =>
		DEFINITION.test(part),
	);
	const blocks = isWide
		? []
		: bodyOf(readTree(markdown), markdown).children.map(rangeOf);
	const from = blocks.findLast((block) => block.from <= range.from)?.from ?? 0;
	const to =
		blocks.find((block) => block.to >= range.to)?.to ?? markdown.length;
	const read = (draft: string) => {
		const end = to + draft.length - markdown.length;
		return charactersIn(`${draft.slice(from, end)}\n\nx`, draft);
	};
	const old = read(markdown);
	const now = read(spliced);
	const before = old.filter((shown) => from + shown.to <= range.from);
	const after = old.filter((shown) => from + shown.from >= range.to);
	const targetless = (marks = "") => marks.replace(/<link [^>]*>/g, "<link>");
	const isSame = (one: MarkedShown, other: MarkedShown | undefined) =>
		one.text === other?.text &&
		(one.marks === other.marks ||
			(!isInText && targetless(one.marks) === targetless(other.marks)));
	const added = now.length - before.length - after.length;
	return (
		added >= 0 &&
		added <= text.replace(/\s/g, "").length &&
		before.every((shown, index) => isSame(shown, now[index])) &&
		after.every((shown, index) =>
			isSame(shown, now[now.length - after.length + index]),
		)
	);
}

function encodedEnds(text: string): string[] {
	const encoded = (character: string) =>
		`&#x${character.codePointAt(0)?.toString(16).toUpperCase()};`;
	const [first = "", ...rest] = text;
	const last = rest.pop();
	if (last === undefined) return [encoded(first)];
	const middle = rest.join("");
	return [
		encoded(first) + middle + last,
		first + middle + encoded(last),
		encoded(first) + middle + encoded(last),
	];
}

export function passageIn(markdown: string, selected: Range): string {
	const { range, shared, starts, ends } = marksCutBy(markdown, selected);
	const start = cut(markdown, starts.slice(shared), range.from, "after");
	const end = cut(markdown, ends.slice(shared), range.to, "before");
	return start.text + markdown.slice(start.at, end.at) + end.text;
}

export function spliceMarkdown(
	markdown: string,
	selected: Range,
	text: string,
	{ isVerbatim = false } = {},
): Splice | null {
	const { range, isInText, shared, starts, ends } = marksCutBy(
		markdown,
		selected,
	);
	for (const kept of new Set([shared, isInText ? 0 : shared])) {
		const before = cut(markdown, starts.slice(kept), range.from, "before");
		const after = cut(markdown, ends.slice(kept), range.to, "after");
		const from = Math.max(range.from, before.at);
		const replaced = { from, to: Math.max(from, Math.min(range.to, after.at)) };
		const isExact =
			replaced.from === selected.from && replaced.to === selected.to;
		if (isVerbatim && !isExact) continue;
		const canEncode = text && isInText && !isVerbatim;
		for (const insert of [text, ...(canEncode ? encodedEnds(text) : [])]) {
			const splice = joined(markdown, replaced, before, insert, after);
			if (isSoundSplice(markdown, range, splice.markdown, text, isInText))
				return splice;
		}
	}
	return null;
}

/**
 * Remove every one of `ranges`, which must be ordered and disjoint, in one
 * step. Null when they have to go one at a time, or cannot go.
 */
export function spliceOut(
	markdown: string,
	ranges: readonly Range[],
): { markdown: string; edits: Edit[] } | null {
	const edits: Edit[] = [];
	for (const selected of ranges) {
		const { range, shared, starts, ends } = marksCutBy(markdown, selected);
		const before = cut(markdown, starts.slice(shared), range.from, "before");
		const after = cut(markdown, ends.slice(shared), range.to, "after");
		const isExact =
			Math.max(range.from, before.at) === selected.from &&
			Math.min(range.to, after.at) === selected.to;
		if (!isExact) return null;
		edits.push(...joined(markdown, selected, before, "", after).edits);
	}
	if (edits.some(({ from }, index) => from < (edits[index - 1]?.to ?? 0)))
		return null;

	const written = edits.reduceRight(
		(text, { from, to, insert }) =>
			text.slice(0, from) + insert + text.slice(to),
		markdown,
	);
	const read = (draft: string) =>
		charactersIn(draft, draft, bodyOf(readTree(draft), draft));
	let next = 0;
	const kept = read(markdown).filter((shown) => {
		while ((ranges[next]?.to ?? Number.POSITIVE_INFINITY) <= shown.from) next++;
		return shown.to <= (ranges[next]?.from ?? Number.POSITIVE_INFINITY);
	});
	const now = read(written);
	const isSound =
		now.length === kept.length &&
		kept.every(
			({ text, marks }, index) =>
				text === now[index]?.text && marks === now[index]?.marks,
		);
	return isSound ? { markdown: written, edits } : null;
}
