import type { TextPatch } from "@/lib/history/patch";
import { render, textEdits } from "@/lib/review/merge";

function shiftOffset(edits: TextPatch[], offset: number): number {
	let shift = 0;
	for (const { from, to, insert } of edits) {
		if (from >= offset) break;
		if (to > offset)
			return from + shift + Math.min(offset - from, insert.length);
		shift += insert.length - (to - from);
	}
	return offset + shift;
}

/** Where `offset` in `before` falls in `after`, beside the same words. */
export function carryOffset(
	before: string,
	after: string,
	offset: number,
): number {
	return shiftOffset(textEdits(before, after), offset);
}

/** The step from `before` to `after`, as edits to `shown`, another form of `before`. */
export function carryEdits(
	shown: string,
	before: string,
	after: string,
): TextPatch[] {
	const forms = textEdits(before, shown);
	const place = (offset: number) =>
		offset === before.length ? shown.length : shiftOffset(forms, offset);
	return textEdits(before, after).map(({ from, to, insert }) => ({
		from: place(from),
		to: Math.max(place(from), place(to)),
		insert,
	}));
}

export function applyEdits(text: string, edits: TextPatch[]): string {
	return render(text, { from: 0, to: text.length }, edits);
}
