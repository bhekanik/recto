import { rangeFinder } from "@/lib/markdown/same-range";

/**
 * The caret as a UTF-16 offset into the canonical Markdown, for surfaces
 * whose own positions are not Markdown offsets (ProseMirror's tree, or a
 * CodeMirror buffer that canonicalisation may still reshape). A private-use
 * character is written at the caret in a throwaway copy, the copy is turned
 * into canonical Markdown, and the character is found again. It is never
 * escaped or dropped, and it never touches the live document.
 */
export const CARET_SENTINEL = "";

const isPadding = (character: string | undefined): boolean =>
	character === " " || character === "-";

/**
 * The sentinel's place as an offset into `markdown`, or null if lost. In a
 * table the sentinel can widen its column, so `marked` may hold more padding
 * than `markdown`: everything else is counted, then the padding at the caret.
 */
export function caretOffsetIn(marked: string, markdown: string): number | null {
	const at = marked.indexOf(CARET_SENTINEL);
	if (at < 0) return null;
	const before = marked.slice(0, at);
	if (markdown.startsWith(before)) return at;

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
		if (!markdown.includes(character)) free.push(character);
	}
	const [open, close] = free;
	return open && close ? [open, close] : null;
}

export function rangeBetween(
	marked: string,
	[open, close]: readonly [string, string],
	markdown: string,
): Range | null {
	const partsAt = (text: string, sentinel: string) => {
		const code = sentinel.charCodeAt(0).toString(16).toUpperCase();
		const parts = text.split(new RegExp(`${sentinel}|&#x${code};`));
		return parts.length === 2 ? parts : null;
	};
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
