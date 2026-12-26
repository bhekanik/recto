import { spliceMarkdown } from "@/lib/markdown/splice";

/**
 * The patch-from-AI-result path (plan 009, Phase A). Pure: splices an AI-rewritten
 * span back into the full document. The grouping controller then turns the
 * returned document into an undo-tree node via `computePatch`, so an AI edit is a
 * child node — reversible by `undo()` — exactly like a hand edit.
 */

export type TransformRange = { from: number; to: number };

/**
 * Replace `doc[from..to)` with `aiText`. Throws on an invalid range so a bad
 * selection can never silently corrupt the document (the caller aborts). A mark
 * the range cuts is closed before `aiText` and opened again after it; throws
 * when the text around the range cannot keep its words, marks and links.
 */
export function applyTransform(
	doc: string,
	range: TransformRange,
	aiText: string,
): string {
	const { from, to } = range;
	if (!Number.isInteger(from) || !Number.isInteger(to)) {
		throw new Error("applyTransform: range bounds must be integers");
	}
	if (from < 0 || to > doc.length || from > to) {
		throw new Error(
			`applyTransform: range out of bounds (from=${from}, to=${to}, len=${doc.length})`,
		);
	}
	const splice = spliceMarkdown(doc, range, aiText);
	if (!splice) {
		throw new Error("applyTransform: the text cannot replace this range");
	}
	return splice.markdown;
}
