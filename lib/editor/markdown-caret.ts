import { bodyOf } from "@/lib/markdown/frontmatter";
import { readTree } from "@/lib/markdown/parse";
import { rangeFinder } from "@/lib/markdown/same-range";
import { readVisible, type VisibleText } from "@/lib/markdown/visible-text";

function partsAt(text: string, sentinel: string): string[] | null {
	const code = sentinel.charCodeAt(0).toString(16).toUpperCase();
	const parts = text.split(new RegExp(`${sentinel}|&#x${code};`));
	return parts.length === 2 ? parts : null;
}

const isPadding = (character: string | undefined): boolean =>
	character === " " || character === "-";

/**
 * The caret as a UTF-16 offset into the canonical Markdown, for surfaces
 * whose own positions are not Markdown offsets (ProseMirror's tree, or a
 * CodeMirror buffer that canonicalisation may still reshape). A private-use
 * character that the draft does not hold is written at the caret in a
 * throwaway copy, the copy is turned into canonical Markdown, and the
 * character is found again. It never touches the live document.
 *
 * The sentinel's place as an offset into `markdown`, or null if lost. In a
 * table the sentinel can widen its column, so `marked` may hold more padding
 * than `markdown`: everything else is counted, then the padding at the caret.
 * The sentinel can also change how the character before it is written, so the
 * result is never inside an entity or an escape of `markdown`.
 */
export function caretOffsetIn(
	marked: string,
	sentinel: string,
	markdown: string,
): number | null {
	const [before, after] = partsAt(marked, sentinel) ?? [];
	if (before === undefined || after === undefined) return null;
	const plain = before + sentinel + after;
	const target = visibleIn(markdown);
	const place = { from: before.length, to: before.length };
	const found = markdown.startsWith(before)
		? place
		: rangeFinder(before + after, markdown)(place);
	const offset =
		found?.from ??
		endOfCharacterBefore(visibleIn(plain).text, sentinel, target) ??
		placeByCount(before, markdown);
	const split = target.places.find(
		({ from, to }) => from < offset && offset < to,
	);
	return split?.to ?? offset;
}

function visibleIn(markdown: string): VisibleText {
	const body = bodyOf(readTree(markdown), markdown);
	return readVisible(markdown, markdown, body);
}

function endOfCharacterBefore(
	marked: string,
	sentinel: string,
	{ text, places }: VisibleText,
): number | null {
	const [before = ""] = marked.split(sentinel);
	if (!text.startsWith(before) || !/\S$/.test(before)) return null;
	return places[before.length - 1]?.to ?? null;
}

function placeByCount(before: string, markdown: string): number {
	let written = 0;
	let padding = 0;
	for (const character of before) {
		if (isPadding(character)) padding += 1;
		else {
			written += character.length;
			padding = 0;
		}
	}
	let offset = 0;
	while (written > 0 && offset < markdown.length) {
		if (!isPadding(markdown[offset])) written -= 1;
		offset += 1;
	}
	while (padding > 0 && isPadding(markdown[offset])) {
		padding -= 1;
		offset += 1;
	}
	return offset;
}

type Range = { from: number; to: number };

export function sentinelsFor(markdown: string): [string, string] | null {
	const free: string[] = [];
	for (let code = 0xe000; code <= 0xf8ff && free.length < 2; code++) {
		const character = String.fromCharCode(code);
		const entity = `&#(?:x0*${code.toString(16)}|0*${code});`;
		const isTaken = new RegExp(`${character}|${entity}`, "i").test(markdown);
		if (!isTaken) free.push(character);
	}
	const [open, close] = free;
	return open && close ? [open, close] : null;
}

export function rangeBetween(
	marked: string,
	[open, close]: readonly [string, string],
	markdown: string,
): Range | null {
	const [before, rest] = partsAt(marked, open) ?? [];
	const [selected, after] = partsAt(rest ?? "", close) ?? [];
	if (before === undefined || selected === undefined) return null;
	return rangeFinder(
		before + selected + after,
		markdown,
	)({
		from: before.length,
		to: before.length + selected.length,
	});
}
