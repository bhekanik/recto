import type { RootContent } from "mdast";
import { normalizeMarkdown, parseMarkdown } from "@/lib/markdown";
import { mergeBranch, type Range } from "@/lib/review/merge";

/** One mark for `&#x20;`, the space Markdown writes at the edge of a paragraph. */
const EDGE_SPACE = "\ufdd0";
const SPACED =
	"(?![\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmr}\\p{scx=Mymr}])[\\p{L}\\p{N}]";
const WORDS_MEET = new RegExp(`${SPACED}\\p{M}*\\n${SPACED}`, "u");
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

const asSeen = (text: string) => text.replaceAll(EDGE_SPACE, " ");
const asWritten = (text: string) => text.replaceAll(EDGE_SPACE, "&#x20;");

const toLine = (block: RootContent, hidden?: string) =>
	`${JSON.stringify(block, (key, value) => (key === "position" || key === hidden ? undefined : value))}\n`;

const blocksOf = (text: string, hidden?: string) =>
	parseMarkdown(asWritten(text))
		.children.map((block) => toLine(block, hidden))
		.join("");

/** Whether each part is whole blocks, the same alone as together. */
const isWhole = (...parts: string[]) =>
	blocksOf(parts.join("")) === parts.map((part) => blocksOf(part)).join("");

const isPlainText = (text: string) =>
	blocksOf(text) ===
	asSeen(text)
		.split("\n\n")
		.map((value) =>
			toLine({ type: "paragraph", children: [{ type: "text", value }] }),
		)
		.join("");

function isBetweenWords(before: string, after: string): boolean {
	const word = segmenter
		.segment(asSeen(before + after))
		.containing(before.length);
	return word === undefined || word.index === before.length;
}

const firstWord = (text: string) =>
	segmenter.segment(text.trim()).containing(0)?.segment;

const startsWith = (text: string, start: string) =>
	text.startsWith(start) && isBetweenWords(start, text.slice(start.length));

/** Both insertions at one place, or null unless each can stay whole. */
function keepBoth(base: string, place: Range, theirs: string, typed: string) {
	const there = asSeen(base.slice(place.from, place.to));
	const sides = [theirs, typed].map(asSeen);
	const from = sides.every((text) => text.startsWith(there)) ? there.length : 0;
	const rest = there.length - from;
	if (!sides.every((text) => text.endsWith(there.slice(from)))) return null;
	const cut = (text: string) => text.slice(from, text.length - rest);
	const [other, own] = [cut(theirs), cut(typed)];
	const first = other.replace(/[\s\ufdd0]+$/, "");
	const last = own.replace(/^[\s\ufdd0]+/, "");
	if (startsWith(asSeen(own), asSeen(first))) return typed;
	if (last && startsWith(asSeen(other), asSeen(own).trimEnd())) return theirs;
	if (firstWord(first) === firstWord(last)) return null;

	const before = base.slice(0, place.from) + typed.slice(0, from);
	const after = typed.slice(typed.length - rest) + base.slice(place.to);
	const isPlain = [first.trimStart(), last.trimEnd()].every(isPlainText);
	const [line, block] = other.includes("\n") ? [own, other] : [other, own];
	let whole: string | undefined;
	if (!block.includes("\n")) {
		const isSpaced =
			first !== other || last !== own || WORDS_MEET.test(`${first}\n${last}`);
		const added = last ? (isSpaced ? " " : "") + last : own;
		whole = before + first + added + after;
		const structure = blocksOf(whole, "value");
		const isSafe =
			(isPlain || last === "") &&
			isBetweenWords(before + first, added + after) &&
			[other, own].every(
				(text) =>
					isBetweenWords(before, text + after) &&
					isBetweenWords(before + text, after) &&
					blocksOf(before + text + after, "value") === structure,
			);
		if (!isSafe) return null;
	} else if (line.includes("\n")) {
		const parts = [before, `${first}\n\n`, last, after];
		const isSafe =
			isPlain &&
			isWhole(...parts) &&
			[line, block].every((text) => isWhole(before, text, after));
		if (!isSafe) return null;
		whole = parts.join("");
	} else if (isWhole(before, block, after)) {
		whole = [
			[before + line, block, after],
			[before, block, line + after],
		]
			.find((parts) => isWhole(...parts))
			?.join("");
	}
	return (
		whole?.slice(place.from, whole.length - base.length + place.to) ?? null
	);
}

/** The text of two windows that both typed after `base`. Where both cannot stay whole, `typed` does. */
export function joinTyped(base: string | null, theirs: string, typed: string) {
	const read = (text: string) =>
		normalizeMarkdown(text).replaceAll("&#x20;", EDGE_SPACE);
	const before = read(base ?? "");
	const { markdown: joined, conflicts } = mergeBranch(
		before,
		read(theirs),
		read(typed),
		undefined,
		(...place) => keepBoth(before, ...place),
	);
	const markdown = asWritten(joined);
	return base !== null && normalizeMarkdown(markdown) === markdown
		? { markdown, isTheirTextReplaced: conflicts.length > 0 }
		: { markdown: typed, isTheirTextReplaced: typed !== theirs };
}
