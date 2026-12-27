import { type CommentAnchor, locateAnchor } from "@/lib/review/anchor";
import {
	applyGuardedEdits,
	type GuardedResult,
	type ResolvedEdit,
} from "./guarded-edits";

export type { ResolvedEdit };

type BatchResult = GuardedResult & { dropped: number };

/**
 * Resolve one suggestion's anchor against `markdown` via plan 010's `locateAnchor`.
 * Returns the located span + replacement, or `null` when the quote can't be
 * relocated with confidence (the caller counts these as dropped — never applied).
 */
export function resolveEdit(
	markdown: string,
	anchor: CommentAnchor,
	replacement: string,
): ResolvedEdit | null {
	const range = locateAnchor(markdown, anchor);
	if (!range) return null;
	return { from: range.from, to: range.to, replacement };
}

/** Two half-open ranges overlap when each starts before the other ends. */
function overlaps(a: ResolvedEdit, b: ResolvedEdit): boolean {
	return a.from < b.to && b.from < a.to;
}

export function applyEdits(
	markdown: string,
	edits: { anchor: CommentAnchor; replacement: string }[],
): BatchResult {
	const resolved: ResolvedEdit[] = [];
	for (const edit of edits) {
		const r = resolveEdit(markdown, edit.anchor, edit.replacement);
		if (r) resolved.push(r);
	}

	resolved.sort((a, b) => a.from - b.from || a.to - b.to);
	const kept: ResolvedEdit[] = [];
	for (const edit of resolved) {
		if (!kept.some((k) => overlaps(k, edit))) kept.push(edit);
	}

	const result = applyGuardedEdits(markdown, kept);
	return { ...result, dropped: edits.length - result.applied };
}
