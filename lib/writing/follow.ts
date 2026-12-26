import { diffArrays, diffWordsWithSpace } from "diff";

import { FLAG_GUARD } from "@/lib/markdown/flags";
import {
	lettersOf,
	readVisible,
	type VisibleText,
} from "@/lib/markdown/visible-text";
import type { Range } from "./targets";

const MAX_CHANGES = 400;
const BLOCK = /\S(?:(?!\n[ \t]*\r?\n)[\s\S])*/g;
const LETTER = /[\p{L}\p{M}\p{N}]/gu;
const WORD_BEFORE = /[\p{L}\p{N}][^\p{L}\p{N}]+$/u;
const WORD_AFTER = /^[^\p{L}\p{N}]+[\p{L}\p{N}]/u;
const WORD_START = /^[\p{L}\p{N}]/u;
const WORD_END = /[\p{L}\p{M}\p{N}]$/u;
const NO_WORD = /^[^\p{L}\p{N}]*$/u;

type Passage = { start: number; source: string };
type Pair = { old: Passage; now: Passage; isWhole: boolean };

function withSameLetters(
	old: string,
	now: string,
	{ from, to }: Range,
): Range | null | undefined {
	const oldLetters = [...old.matchAll(LETTER)];
	const nowLetters = [...now.matchAll(LETTER)];
	if (oldLetters.join("") !== nowLetters.join("")) return undefined;
	const first = oldLetters.findIndex(({ index }) => index >= from);
	const last = oldLetters.findLastIndex(({ index }) => index < to);
	const start = nowLetters[first];
	const end = nowLetters[last];
	if (!start || !end || last < first) return null;
	const oldStart = oldLetters[first]?.index ?? from;
	const oldEnd = (oldLetters[last]?.index ?? to) + end[0].length;
	const nowEnd = end.index + end[0].length;
	const before = old.slice(from, oldStart);
	const after = old.slice(oldEnd, to);
	return {
		from: now.slice(0, start.index).endsWith(before)
			? start.index - before.length
			: start.index,
		to: now.startsWith(after, nowEnd) ? nowEnd + after.length : nowEnd,
	};
}

function withSameWords(
	old: string,
	now: string,
	{ from, to }: Range,
): Range | null {
	let start = 0;
	let nowStart = 0;
	for (const part of diffWordsWithSpace(old, now, {
		maxEditLength: MAX_CHANGES,
	}) ?? []) {
		const { length } = part.value;
		if (!part.added && !part.removed && start <= from && to <= start + length) {
			const left = old.slice(start, from);
			const isKnown =
				WORD_BEFORE.test(left) ||
				WORD_AFTER.test(old.slice(to, start + length)) ||
				(start === 0 && nowStart === 0 && NO_WORD.test(left));
			const delta = nowStart - start;
			return isKnown ? { from: from + delta, to: to + delta } : null;
		}
		if (!part.added) start += length;
		if (!part.removed) nowStart += length;
	}
	return null;
}

function blocksOf(draft: string): Passage[] {
	return [...draft.matchAll(BLOCK)].map((match) => ({
		start: match.index,
		source: match[0].trimEnd(),
	}));
}

function joined(blocks: Passage[], draft: string): Passage {
	const start = blocks[0]?.start ?? 0;
	const last = blocks.at(-1);
	const end = last ? last.start + last.source.length : start;
	return { start, source: draft.slice(start, end) };
}

function pairsOf(before: string, after: string): Pair[] {
	const old = blocksOf(before);
	const now = blocksOf(after);
	const changes = diffArrays(old, now, {
		maxEditLength: MAX_CHANGES,
		comparator: (one, other) => one.source === other.source,
	});
	const pairs: Pair[] = [];
	let at = 0;
	let nowAt = 0;
	let removed = 0;
	const add = (count: number, nowCount: number) => {
		const from = old.slice(at, at + count);
		const to = now.slice(nowAt, nowAt + nowCount);
		if (count === nowCount)
			from.forEach((block, i) => {
				pairs.push({ old: block, now: to[i] ?? block, isWhole: true });
			});
		else
			pairs.push({
				old: joined(from, before),
				now: joined(to, after),
				isWhole: false,
			});
		at += count;
		nowAt += nowCount;
		removed = 0;
	};
	for (const { value, ...part } of changes ?? []) {
		if (part.removed) removed = value.length;
		else if (part.added) add(removed, value.length);
		else {
			if (removed > 0) add(removed, 0);
			add(value.length, value.length);
		}
	}
	return pairs;
}

function placesOf(token: string, source: string): number[] {
	const places: number[] = [];
	let at = source.indexOf(token);
	while (at !== -1) {
		places.push(at);
		at = source.indexOf(token, at + token.length);
	}
	return places;
}

function lettersBefore({ text, places }: VisibleText, at: number): number {
	const end = places.findIndex((place) => place.to > at);
	return lettersOf(end === -1 ? text : text.slice(0, end)).length;
}

function isInsideWord(draft: string, at: number): boolean {
	return (
		WORD_END.test(draft.slice(Math.max(0, at - 2), at)) &&
		WORD_START.test(draft.slice(at, at + 2))
	);
}

export function isSamePassage(
	before: string,
	range: Range,
	after: string,
	place: Range,
): boolean {
	return (
		before.slice(range.from, range.to) === after.slice(place.from, place.to) &&
		isInsideWord(before, range.from) === isInsideWord(after, place.from) &&
		isInsideWord(before, range.to) === isInsideWord(after, place.to)
	);
}

export function followThroughBlocks(before: string, after: string) {
	const pairs = pairsOf(before, after);
	const read = new Map<Passage, VisibleText>();
	const seen = (passage: Passage, draft: string): VisibleText => {
		const known = read.get(passage) ?? readVisible(passage.source, draft);
		read.set(passage, known);
		return known;
	};
	const pairOf = ({ from, to }: Range) =>
		pairs.find(
			({ old }) => old.start <= from && to <= old.start + old.source.length,
		);

	const words = (range: Range): Range | null => {
		const pair = pairOf(range);
		if (!pair) return null;
		const { old, now, isWhole } = pair;
		const from = range.from - old.start;
		const to = range.to - old.start;
		if (old.source === now.source)
			return { from: now.start + from, to: now.start + to };
		const was = seen(old, before);
		const is = seen(now, after);
		const inside = {
			from: was.places.findIndex((place) => place.from >= from),
			to: was.places.findLastIndex((place) => place.to <= to) + 1,
		};
		if (inside.from === -1 || inside.to <= inside.from) return null;
		let found = withSameLetters(was.text, is.text, inside);
		if (found === undefined && isWhole)
			found = withSameWords(was.text, is.text, inside);
		const first = found && is.places[found.from];
		const last = found && is.places[found.to - 1];
		return first && last
			? { from: now.start + first.from, to: now.start + last.to }
			: null;
	};

	const flag = (range: Range): Range | null => {
		const pair = pairOf(range);
		if (!pair) return null;
		const { old, now, isWhole } = pair;
		const delta = now.start - old.start;
		if (old.source === now.source)
			return { from: range.from + delta, to: range.to + delta };
		const was = seen(old, before);
		const is = seen(now, after);
		const token = before.slice(range.from, range.to).replace(FLAG_GUARD, "");
		const own = range.to - token.length - old.start;
		let oldPlaces = placesOf(token, old.source);
		let nowPlaces = placesOf(token, now.source);
		if (lettersOf(was.text) === lettersOf(is.text)) {
			const count = lettersBefore(was, own);
			oldPlaces = oldPlaces.filter((at) => lettersBefore(was, at) === count);
			nowPlaces = nowPlaces.filter((at) => lettersBefore(is, at) === count);
		} else if (!isWhole || oldPlaces.length !== nowPlaces.length) return null;
		const found = nowPlaces[oldPlaces.indexOf(own)];
		if (found === undefined) return null;
		const at = now.start + found;
		return {
			from: after[at - 1] === FLAG_GUARD ? at - 1 : at,
			to: at + token.length,
		};
	};

	return { words, flag };
}
