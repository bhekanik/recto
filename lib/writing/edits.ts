import { type Edit, halfMarksFinder } from "../markdown/cut-marks";
import { addsHeader } from "../markdown/frontmatter";
import { harmlessWords, targetKeeper } from "../markdown/kept-markup";
import { normalizeMarkdown } from "../markdown/normalize";
import {
	fitsAsWritten,
	type Surroundings,
	spliceBack,
	spliceMarkdown,
	spliceOut,
	spliceWording,
	surroundings,
	wordingIn,
} from "../markdown/splice";
import type {
	AlternativeCandidate,
	AlternativeGroup,
	GhostSpan,
	WritingState,
} from "./state";
import { emptyWritingState, mapWritingState } from "./state";

type Place = { location: number; length: number };
const STARTS_WITH_RULE =
	/^\uFEFF?\s*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})(?:[\r\n]|$)/;

type Turn = { group: AlternativeGroup; around: Surroundings; edits: Edit[] };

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

function onOneLine(text: string): string {
	return text.replace(/\s*[\r\n]\s*/g, " ").trim();
}

/**
 * Add `typed`, on one line, as a wording for `[from, to)` of `markdown`,
 * starting a passage there (its current text as the original) when none covers
 * it. Null for a range that overlaps another passage, so passages never nest.
 */
export function adding(
	state: WritingState,
	typed: string,
	author: AlternativeCandidate["author"],
	scope: AlternativeGroup["scope"],
	from: number,
	to: number,
	markdown: string,
	newId: () => string,
): WritingState | null {
	const text = onOneLine(typed);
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

export function withoutNewTargets(
	state: WritingState,
	texts: readonly string[],
	scope: AlternativeGroup["scope"],
	range: { from: number; to: number },
	markdown: string,
): string[] {
	const isHarmless = harmlessWords(markdown, range);
	const doubtful = texts.map(onOneLine).filter((text) => !isHarmless(text));
	if (doubtful.length === 0) return [...texts];
	const isHere = ({ detached, location, length }: AlternativeGroup) =>
		!detached && location === range.from && location + length === range.to;
	const groups = state.alternatives.filter(isHere);
	const known = groups.flatMap(({ candidates }) => candidates);
	const { draft, shift } = surroundings(
		markdown,
		range,
		[...doubtful, ...known.map(({ text }) => text)],
		{ isLocal: true },
	);
	const [from, to] = [range.from - shift, range.to - shift];
	const local = {
		...emptyWritingState(),
		alternatives: groups.map((group) => ({ ...group, location: from })),
	};
	const keeps = targetKeeper(draft, markdown);
	const isKept = (text: string) => {
		if (!keeps(draft.slice(0, from) + text + draft.slice(to))) return false;
		const added = adding(local, text, "ai", scope, from, to, draft, () =>
			crypto.randomUUID(),
		);
		const group = added?.alternatives[0];
		const wording = group?.candidates.find((one) => one.text === text);
		const chosen =
			added && group && wording
				? choosing(added, wording.id, group.id, draft)
				: null;
		return !chosen || keeps(chosen.markdown);
	};
	return texts.filter((typed) => {
		const text = onOneLine(typed);
		return isHarmless(text) || isKept(text);
	});
}

export function fittingAsWritten(
	markdown: string,
	range: { from: number; to: number },
	texts: readonly string[],
): string[] {
	const around = surroundings(markdown, range, texts, { isLocal: true });
	const { draft, shift } = around;
	const place = { from: range.from - shift, to: range.to - shift };
	const keeps = targetKeeper(draft, markdown);
	const putIn = (
		into: string,
		{ from, to }: { from: number; to: number },
		text: string,
	) => into.slice(0, from) + text + into.slice(to);
	const hidesText = (written: string) =>
		STARTS_WITH_RULE.test(written) &&
		(addsHeader(markdown, written) ||
			addsHeader(markdown, normalizeMarkdown(written)));
	return texts.filter(
		(text) =>
			text.trim() !== "" &&
			keeps(putIn(draft, place, text)) &&
			fitsAsWritten(around, place, text) &&
			!hidesText(putIn(markdown, range, text)),
	);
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
	chosenId?: string,
) {
	let next = state;
	let written = markdown;
	for (const edit of edits) {
		written =
			written.slice(0, edit.from) + edit.insert + written.slice(edit.to);
		next = mapWritingState(next, edit, written);
	}
	return {
		state: withWholeMarks(state, markdown, next, written, chosenId),
		markdown: written,
	};
}

function withWholeMarks(
	state: WritingState,
	markdown: string,
	next: WritingState,
	written: string,
	chosenId: string | undefined,
): WritingState {
	const finders = new Map<string, ReturnType<typeof halfMarksFinder>>();
	const halvesIn = (draft: string, { location, length }: Place) => {
		const find = finders.get(draft) ?? halfMarksFinder(draft);
		finders.set(draft, find);
		return find({ from: location, to: location + length });
	};
	const textAt = (draft: string, { location, length }: Place) =>
		draft.slice(location, location + length);
	const wholeOf = (old: Place | undefined, place: Place) => {
		if (!old || textAt(markdown, old) === textAt(written, place)) return null;
		const halves = halvesIn(written, place);
		if (!halves.length || halvesIn(markdown, old).length) return null;
		let [from, to] = [place.location, place.location + place.length];
		for (const half of halves)
			if (half.from - from < to - half.to) from = Math.max(from, half.to);
			else to = Math.min(to, half.from);
		return { location: from, length: to - from };
	};
	const ghosts = next.ghosts
		.map((ghost) => ({
			...ghost,
			...wholeOf(
				state.ghosts.find(({ id }) => id === ghost.id),
				ghost,
			),
		}))
		.filter(({ length }) => length > 0);
	const alternatives = next.alternatives.map((group) => {
		const old = state.alternatives.find(({ id }) => id === group.id);
		const isExempt = group.detached || group.id === chosenId;
		const place = isExempt ? null : wholeOf(old, group);
		if (!old || !place) return group;
		if (textAt(written, place) !== textAt(markdown, old).trim())
			return { ...group, detached: true };
		const candidates = old.candidates.map((candidate) => ({
			...candidate,
			text: candidate.text.trim(),
		}));
		return { ...group, ...place, candidates };
	});
	return { ...next, alternatives, ghosts };
}

/**
 * Remove `ranges`, which must be ordered, and carry `state` along.
 * Null when the words around one of them would not stay the same.
 */
export function removingRanges(
	state: WritingState,
	markdown: string,
	ranges: readonly { from: number; to: number }[],
): { state: WritingState; markdown: string } | null {
	const splice = spliceOut(markdown, ranges);
	return splice && mappedThrough(state, markdown, splice.edits);
}

function turned(
	{ group, around, edits }: Turn,
	splice: { markdown: string; edits: Edit[] } | null,
): Turn | null {
	if (!splice) return null;
	let state: WritingState = {
		...emptyWritingState(),
		alternatives: [group],
	};
	let draft = around.draft;
	for (const edit of splice.edits) {
		draft = draft.slice(0, edit.from) + edit.insert + draft.slice(edit.to);
		state = mapWritingState(state, edit, draft);
	}
	const [next] = state.alternatives;
	return next && !next.detached && draft === splice.markdown
		? {
				group: next,
				around: { ...around, draft },
				edits: [...edits, ...splice.edits],
			}
		: null;
}

function turnedTo(turn: Turn, candidateId: string): Turn | null {
	const { group, around } = turn;
	const candidate = group.candidates.find(({ id }) => id === candidateId);
	if (!candidate) return null;
	if (candidateId === group.activeId) return turn;
	const firstId = group.candidates[0]?.id ?? candidateId;
	const isFirst = candidateId === firstId;
	const first =
		!isFirst && group.activeId !== firstId ? turnedTo(turn, firstId) : null;
	if (first) return turnedTo(first, candidateId);
	const passage = {
		from: group.location,
		to: group.location + group.length,
	};
	const put = isFirst ? spliceBack : spliceWording;
	const splice = put(around, passage, candidate.text);
	if (!splice) return null;
	const candidates = group.candidates.map((c) =>
		c.id === group.activeId
			? { ...c, text: wordingIn(around, passage, splice.split) }
			: c,
	);
	const next = turned(
		{ ...turn, group: { ...group, candidates, activeId: candidateId } },
		splice,
	);
	if (!next || group.activeId !== firstId) return next;
	const back = turnedTo(next, firstId);
	return back?.around.draft === around.draft ? next : null;
}

/**
 * Show `candidateId` in its passage: the resulting text and its state.
 * `article` replaces the a/an before the passage in the same change. A wording
 * that goes out of the text keeps the marks the passage cut, closed. Every
 * other wording takes the place of the first one, and only when choosing the
 * first one again gives back the same text.
 */
export function choosing(
	state: WritingState,
	candidateId: string,
	groupId: string,
	markdown: string,
	article?: { from: number; to: number; text: string },
): { state: WritingState; markdown: string } | null {
	const group = state.alternatives.find(({ id }) => id === groupId);
	if (
		!group ||
		group.detached ||
		group.location + group.length > markdown.length ||
		!group.candidates.some(({ id }) => id === candidateId) ||
		(article && article.to > group.location)
	)
		return null;
	if (candidateId === group.activeId && !article) return { state, markdown };
	const around = surroundings(
		markdown,
		{
			from: article?.from ?? group.location,
			to: group.location + group.length,
		},
		group.candidates.map(({ text }) => text),
	);
	const { shift } = around;
	const moved = (by: number, one: AlternativeGroup) => ({
		...one,
		location: one.location + by,
	});
	const chosen = turnedTo(
		{ group: moved(-shift, group), around, edits: [] },
		candidateId,
	);
	const place = article && {
		from: article.from - shift,
		to: article.to - shift,
	};
	const turn =
		chosen && place
			? turned(chosen, spliceBack(chosen.around, place, article.text))
			: chosen;
	if (!turn) return null;
	const next = mappedThrough(
		state,
		markdown,
		turn.edits.map(({ from, to, insert }) => ({
			from: from + shift,
			to: to + shift,
			insert,
		})),
		groupId,
	);
	if (addsHeader(markdown, next.markdown)) return null;
	const alternatives = next.state.alternatives.map((one) =>
		one.id === groupId ? moved(shift, turn.group) : one,
	);
	return { ...next, state: { ...next.state, alternatives } };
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
