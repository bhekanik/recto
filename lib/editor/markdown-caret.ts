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

export function passageAtCaret(
	markdown: string,
	passage: string,
	caret: number | null,
): { from: number; to: number } | null {
	const places: { from: number; to: number }[] = [];
	let from = markdown.indexOf(passage);
	while (from !== -1) {
		places.push({ from, to: from + passage.length });
		from = markdown.indexOf(passage, from + 1);
	}
	const held =
		caret === null
			? places
			: places.filter(
					({ from, to }) =>
						markdown.slice(caret, from).trim() === "" &&
						markdown.slice(to, caret).trim() === "",
				);
	return held.length === 1 ? (held[0] ?? null) : null;
}
