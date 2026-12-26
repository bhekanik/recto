import { passageIn, spliceMarkdown, spliceOut } from "../markdown/splice";
import type {
	AlternativeCandidate,
	AlternativeGroup,
	GhostSpan,
	WritingState,
} from "./state";
import { mapWritingState } from "./state";

/** The ghost under `location`, edges included (`WritingState.ghost(containing:)`). */
export function ghostContaining(
	state: WritingState,
	location: number,
): GhostSpan | undefined {
	return state.ghosts.find(
		(ghost) =>
			ghost.location <= location && location <= ghost.location + ghost.length,
	);
}

/** Ghost `[from, to)`, joining any ghost it touches (`WritingState.ghosting`). */
export function ghosting(
	state: WritingState,
	from: number,
	to: number,
	newId: () => string,
): WritingState | null {
	if (to <= from) return null;
	let start = from;
	let end = to;
	const kept = state.ghosts.filter((ghost) => {
		const touches =
			ghost.location <= end && start <= ghost.location + ghost.length;
		if (touches) {
			start = Math.min(start, ghost.location);
			end = Math.max(end, ghost.location + ghost.length);
		}
		return !touches;
	});
	const ghosts = [
		...kept,
		{ id: newId(), location: start, length: end - start },
	].sort((a, b) => a.location - b.location);
	return { ...state, ghosts };
}

export function reviving(state: WritingState, ghostId: string): WritingState {
	return {
		...state,
		ghosts: state.ghosts.filter((ghost) => ghost.id !== ghostId),
	};
}

/** The attached passage containing `location`, edges included. */
export function groupContaining(
	state: WritingState,
	location: number,
): AlternativeGroup | undefined {
	return state.alternatives.find(
		(group) =>
			!group.detached &&
			group.location <= location &&
			location <= group.location + group.length,
	);
}

/**
 * Add `text` as a wording for `[from, to)` of `markdown`, starting a passage
 * there (its current text as the original) when none covers it. Null for a
 * range that overlaps another passage, so passages never nest.
 */
export function adding(
	state: WritingState,
	text: string,
	author: AlternativeCandidate["author"],
	scope: AlternativeGroup["scope"],
	from: number,
	to: number,
	markdown: string,
	newId: () => string,
): WritingState | null {
	if (to <= from || to > markdown.length || text.length === 0) return null;
	const exact = state.alternatives.findIndex(
		(group) =>
			!group.detached && group.location === from && group.length === to - from,
	);
	if (exact !== -1) {
		const group = state.alternatives[exact];
		if (!group || group.candidates.some((candidate) => candidate.text === text))
			return state;
		const alternatives = [...state.alternatives];
		alternatives[exact] = {
			...group,
			candidates: [...group.candidates, { id: newId(), text, author }],
		};
		return { ...state, alternatives };
	}
	const overlaps = state.alternatives.some(
		(group) =>
			!group.detached &&
			group.location < to &&
			from < group.location + group.length,
	);
	if (overlaps) return null;
	const original: AlternativeCandidate = {
		id: newId(),
		text: markdown.slice(from, to),
		author: "human",
	};
	const candidates =
		text === original.text
			? [original]
			: [original, { id: newId(), text, author }];
	return {
		...state,
		alternatives: [
			...state.alternatives,
			{
				id: newId(),
				scope,
				location: from,
				length: to - from,
				candidates,
				activeId: original.id,
				detached: false,
			},
		],
	};
}

/**
 * Add each of `texts` as a wording for `[from, to)`, as one state
 * (`addSuggestedAlternatives` on the Mac). A wording `adding` refuses is
 * skipped; null when none could be added.
 */
export function addingAll(
	state: WritingState,
	texts: readonly string[],
	author: AlternativeCandidate["author"],
	scope: AlternativeGroup["scope"],
	from: number,
	to: number,
	markdown: string,
	newId: () => string,
): WritingState | null {
	let next: WritingState | null = null;
	for (const text of texts) {
		next =
			adding(next ?? state, text, author, scope, from, to, markdown, newId) ??
			next;
	}
	return next;
}

/**
 * Replace `[from, to)` of `markdown` with `text` as it is written, and carry
 * `state` along. Null when the words around it would not stay the same.
 */
export function replacing(
	state: WritingState,
	markdown: string,
	range: { from: number; to: number },
	text: string,
): { state: WritingState; markdown: string } | null {
	const splice = spliceMarkdown(markdown, range, text, { isVerbatim: true });
	return splice && mappedThrough(state, markdown, splice.edits);
}

function mappedThrough(
	state: WritingState,
	markdown: string,
	edits: readonly { from: number; to: number; insert: string }[],
): { state: WritingState; markdown: string } {
	let next = state;
	let written = markdown;
	for (const edit of edits.toReversed()) {
		written =
			written.slice(0, edit.from) + edit.insert + written.slice(edit.to);
		next = mapWritingState(next, edit, written);
	}
	return { state: next, markdown: written };
}

/**
 * Remove `ranges`, which must be ordered and disjoint, and carry `state` along.
 * They go together where they can, since each step reads the whole draft.
 */
export function removingRanges(
	state: WritingState,
	markdown: string,
	ranges: readonly { from: number; to: number }[],
): { state: WritingState; markdown: string } | null {
	const [first] = ranges;
	if (!first) return { state, markdown };
	if (ranges.length === 1) return replacing(state, markdown, first, "");
	const splice = spliceOut(markdown, ranges);
	if (splice) return mappedThrough(state, markdown, splice.edits);
	const middle = Math.floor(ranges.length / 2);
	const last = removingRanges(state, markdown, ranges.slice(middle));
	return (
		last && removingRanges(last.state, last.markdown, ranges.slice(0, middle))
	);
}

/**
 * Show `candidateId` in its passage: the resulting text and its state.
 * `article` replaces the a/an before the passage in the same change. A wording
 * that goes out of the text keeps the marks the passage cut, closed.
 */
export function choosing(
	state: WritingState,
	candidateId: string,
	groupId: string,
	markdown: string,
	article?: { from: number; to: number; text: string },
): { state: WritingState; markdown: string } | null {
	const index = state.alternatives.findIndex(
		(group) => group.id === groupId && !group.detached,
	);
	const group = state.alternatives[index];
	const candidate = group?.candidates.find((c) => c.id === candidateId);
	if (!group || !candidate || group.location + group.length > markdown.length)
		return null;
	if (article && article.to > group.location) return null;
	const isShown = candidateId === group.activeId;
	const passage = {
		from: group.location,
		to: group.location + group.length,
	};
	const candidates = isShown
		? group.candidates
		: group.candidates.map((c) =>
				c.id === group.activeId
					? { ...c, text: passageIn(markdown, passage) }
					: c,
			);
	const alternatives = [...state.alternatives];
	alternatives[index] = { ...group, candidates, activeId: candidateId };
	const chosen = isShown
		? { state, markdown }
		: replacing({ ...state, alternatives }, markdown, passage, candidate.text);
	return chosen && article
		? replacing(chosen.state, chosen.markdown, article, article.text)
		: chosen;
}

/** Remove a wording that is not showing; a passage left with its original goes. */
export function removing(
	state: WritingState,
	candidateId: string,
	groupId: string,
): WritingState | null {
	const index = state.alternatives.findIndex((group) => group.id === groupId);
	const group = state.alternatives[index];
	if (
		!group ||
		group.activeId === candidateId ||
		!group.candidates.some((c) => c.id === candidateId)
	) {
		return null;
	}
	const candidates = group.candidates.filter((c) => c.id !== candidateId);
	const alternatives = [...state.alternatives];
	if (candidates.length <= 1) alternatives.splice(index, 1);
	else alternatives[index] = { ...group, candidates };
	return { ...state, alternatives };
}
