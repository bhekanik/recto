import type { RootContent } from "mdast";
import { normalizeMarkdown, splitFrontmatter } from "@/lib/markdown";
import { knownTree, parseMarkdown, readTree } from "@/lib/markdown/parse";
import { mergeBranch, type Range } from "@/lib/review/merge";

const EDGE_SPACE = "\ufdd0";
const SPACED =
	"(?![\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmr}\\p{scx=Mymr}])[\\p{L}\\p{N}]";
const WORDS_MEET = new RegExp(`${SPACED}\\p{M}*\\n${SPACED}`, "u");
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

const asSeen = (text: string) => text.replaceAll(EDGE_SPACE, " ");
const asWritten = (text: string) => text.replaceAll(EDGE_SPACE, "&#x20;");

const toLine = (block: RootContent, isTextHidden = false) =>
	`${JSON.stringify(block, (key, value) => {
		if (key === "position") return undefined;
		return isTextHidden && value?.type === "text" ? "text" : value;
	})}\n`;

const blockLines = new WeakMap<RootContent, string>();
const blockLinesWithoutText = new WeakMap<RootContent, string>();

function blockLineOf(block: RootContent, isTextHidden: boolean): string {
	const known = isTextHidden ? blockLinesWithoutText : blockLines;
	const text = known.get(block) ?? toLine(block, isTextHidden);
	known.set(block, text);
	return text;
}

const SMALL_FRAGMENT_LIMIT = 1024;

const blocksOf = (text: string, isTextHidden = false) => {
	const written = asWritten(text);
	const root =
		written.length < SMALL_FRAGMENT_LIMIT
			? parseMarkdown(written)
			: readTree(written);
	return root.children
		.map((block) => blockLineOf(block, isTextHidden))
		.join("");
};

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

function edgeWords(text: string) {
	const parts = [...segmenter.segment(asSeen(text).trim())];
	const words = parts.filter(({ isWordLike }) => isWordLike);
	const shown = words.length > 0 ? words : parts;
	return { first: shown[0]?.segment, last: shown.at(-1)?.segment };
}

const isBlank = (text: string) => asSeen(text).trim() === "";

const spellsEdgeSpace = (text: string) =>
	text.includes("&#x20;") && blocksOf(text).includes("&#x20;");

const hasFrontmatter = (text: string) =>
	splitFrontmatter(text).frontmatter.trim() !== "";

/** Both insertions at one place, or null unless each can stay whole. */
function keepBoth(base: string, place: Range, theirs: string, typed: string) {
	const there = asSeen(base.slice(place.from, place.to));
	const sides = [theirs, typed].map(asSeen);
	const from = sides.every((text) => text.startsWith(there)) ? there.length : 0;
	const rest = there.length - from;
	if (!sides.every((text) => text.endsWith(there.slice(from)))) return null;
	const cut = (text: string) => text.slice(from, text.length - rest);
	const [other, own] = [cut(theirs), cut(typed)];
	if (isBlank(other) || isBlank(own)) return null;
	const isAtEnd = isBlank(base.slice(place.to));
	const holds = (text: string, part: string) => {
		const start = isAtEnd ? asSeen(part).trimEnd() : asSeen(part);
		const more = asSeen(text).slice(start.length);
		return (
			asSeen(text).startsWith(start) &&
			isBetweenWords(start, more) &&
			(isAtEnd || !isBlank(more))
		);
	};
	if (holds(own, other)) return typed;
	if (holds(other, own)) return theirs;
	const first = other.replace(/[\s\ufdd0]+$/, "");
	const last = own.replace(/^[\s\ufdd0]+/, "");
	const [ends, starts] = [first, last].map(edgeWords);
	if (ends?.first === starts?.first || ends?.last === starts?.last) return null;

	const before = base.slice(0, place.from) + typed.slice(0, from);
	const after = typed.slice(typed.length - rest) + base.slice(place.to);
	const isPlain = [first.trimStart(), last.trimEnd()].every(isPlainText);
	const [line, block] = other.includes("\n") ? [own, other] : [other, own];
	let whole: string | undefined;
	if (!block.includes("\n")) {
		const isSpaced =
			first !== other || last !== own || WORDS_MEET.test(`${first}\n${last}`);
		const added = (isSpaced ? " " : "") + last;
		whole = before + first + added + after;
		const structure = blocksOf(whole, true);
		const isSafe =
			isPlain &&
			isBetweenWords(before + first, added + after) &&
			[other, own].every(
				(text) =>
					isBetweenWords(before, text + after) &&
					isBetweenWords(before + text, after) &&
					blocksOf(before + text + after, true) === structure,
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

function join(base: string | null, theirs: string, typed: string) {
	const texts = [base ?? "", theirs, typed].map((text) =>
		normalizeMarkdown(text),
	);
	const [normBase = "", , normTyped = ""] = texts;
	if (normTyped !== typed && normBase && knownTree(normBase)) {
		readTree(normTyped);
	}
	const [before = "", there = "", here = ""] = texts.map((text) =>
		text.replaceAll("&#x20;", EDGE_SPACE),
	);
	const { markdown: joined, conflicts } = mergeBranch(
		before,
		there,
		here,
		undefined,
		(...place) => keepBoth(before, ...place),
	);
	const markdown = asWritten(joined);
	const [had, theyHave, typedHas] = texts.map(hasFrontmatter);
	return base !== null &&
		!texts.some(spellsEdgeSpace) &&
		normalizeMarkdown(markdown) === markdown &&
		hasFrontmatter(markdown) === (theyHave === had ? typedHas : theyHave)
		? { markdown, isTheirTextReplaced: conflicts.length > 0 }
		: { markdown: typed, isTheirTextReplaced: typed !== theirs };
}

export const joinTyped = (base: string | null, theirs: string, typed: string) =>
	join(base, theirs, typed);
