import type { Nodes } from "mdast";

import { parseMarkdown } from "./parse";

type Span = { from: number; to: number; end: number };

export type VisibleText = {
	text: string;
	ends: number[];
	spans: Span[];
};

type Place = { count: number; end: number };

const LETTER = /[\p{L}\p{N}]/u;
const REST_OF_WORD = /^(?:['’]?[\p{L}\p{M}\p{N}])*/u;
const TEXT_BLOCKS = new Set(["paragraph", "heading", "tableCell", "code"]);
const INLINE_PARENTS = new Set([
	"emphasis",
	"strong",
	"delete",
	"link",
	"linkReference",
]);

let segmenter: Intl.Segmenter | null = null;

function read(markdown: string): VisibleText {
	const parts: string[] = [];
	const ends: number[] = [];
	const spans: Span[] = [];

	const add = (value: string, start: number, stop: number) => {
		let at = start;
		for (let index = 0; index < value.length; index++) {
			const found = markdown.indexOf(value.charAt(index), at);
			if (found !== -1 && found < stop) at = found + 1;
			ends.push(at);
		}
		parts.push(value);
	};
	const walk = (node: Nodes) => {
		const start = node.position?.start.offset ?? 0;
		const end = node.position?.end.offset ?? start;
		const from = ends.length;
		if (
			node.type === "text" ||
			node.type === "inlineCode" ||
			node.type === "code"
		)
			add(node.value, start, end);
		if (node.type === "break") add("\n", start, end);
		if ("children" in node) for (const child of node.children) walk(child);
		if (node.type === "inlineCode" || INLINE_PARENTS.has(node.type))
			spans.push({ from, to: ends.length, end });
		if (TEXT_BLOCKS.has(node.type)) {
			parts.push("\n");
			ends.push(end);
		}
	};
	walk(parseMarkdown(markdown));
	return { text: parts.join(""), ends, spans };
}

let last: { markdown: string; visible: VisibleText } | null = null;

export function readVisibleText(markdown: string): VisibleText {
	if (last?.markdown !== markdown) last = { markdown, visible: read(markdown) };
	return last.visible;
}

export function lettersOf(text: string): string {
	return [...text].filter((char) => LETTER.test(char)).join("");
}

export function countUpTo({ ends }: VisibleText, offset: number): number {
	let low = 0;
	let high = ends.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if ((ends[middle] ?? 0) <= offset) low = middle + 1;
		else high = middle;
	}
	return low;
}

function endOfWord(text: string, count: number): number {
	const before = /\S*$/.exec(text.slice(0, count))?.[0] ?? "";
	const after = /^\S*/.exec(text.slice(count))?.[0] ?? "";
	const start = count - before.length;
	segmenter ??= new Intl.Segmenter(undefined, { granularity: "word" });
	const word = segmenter
		.segment(before + after)
		.containing(Math.max(0, before.length - 1));
	const wordEnd = word ? start + word.index + word.segment.length : count;
	const letters = REST_OF_WORD.exec(after)?.[0].length ?? 0;
	const end = Math.max(count, Math.min(wordEnd, count + letters));
	const rest = after.slice(end - count);
	return LETTER.test(rest) ? end : end + rest.length;
}

export function placesAfter(visible: VisibleText, count: number): Place[] {
	const { text, ends, spans } = visible;
	const placeFrom = (from: number): Place => {
		const end = endOfWord(text, from);
		const outermost = spans.findLast((span) => span.to === end);
		return { count: end, end: outermost?.end ?? ends[end - 1] ?? 0 };
	};
	const first = placeFrom(count);
	const around = spans.filter(
		(span) => span.from < first.count && first.count < span.to,
	);
	return [first, ...around.map((span) => placeFrom(span.to))];
}

export function lettersEnd(
	visible: VisibleText,
	range: { from: number; to: number },
): number {
	const start = countUpTo(visible, range.from);
	const end = countUpTo(visible, range.to);
	for (let count = end; count > start; count--)
		if (
			/[\p{L}\p{N}]$/u.test(visible.text.slice(Math.max(0, count - 2), count))
		)
			return count;
	return end;
}
