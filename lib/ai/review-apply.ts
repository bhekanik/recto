/**
 * Pure edit application for the AI reviewer (plan 011, Phase B). Turns the AI's
 * resolved `quote → replacement` suggestions into a new markdown string that
 * becomes the AI suggestion BRANCH head — the owner reviews the branch's
 * word-level diff and accepts/rejects it in plan 010's review surface, exactly
 * like a human reviewer's branch.
 *
 * Anchoring reuses plan 010's `locateAnchor` verbatim (the SAME locator humans'
 * comments + suggestions use). The load-bearing contracts:
 *   - Unlocatable edits are DROPPED and COUNTED, never mis-applied.
 *   - Overlapping edits never both apply — the later (by start offset) overlapping
 *     edit is DROPPED and COUNTED.
 *   - Surviving edits go through `applyGuardedEdits`, which drops and counts any
 *     edit that the markdown splice refuses, or that adds a target, HTML or a
 *     header.
 * Pure + thoroughly unit-tested (lib/ai/review-apply.test.ts).
 */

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

/**
 * Apply a batch of AI suggestions to `markdown`, resolving each anchor via
 * `resolveEdit` (→ `locateAnchor`). Drops + counts unlocatable, overlapping AND
 * refused edits.
 *
 * @returns the new markdown + how many edits were `applied` and `dropped`.
 * Pure — no I/O, no Convex, no clock.
 */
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
