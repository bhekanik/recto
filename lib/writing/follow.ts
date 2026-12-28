import { diffArrays, diffWordsWithSpace } from "diff";

import { FLAG_GUARD } from "@/lib/markdown/flags";
import { readVisible, type VisibleText } from "@/lib/markdown/visible-text";
import type { Range } from "./targets";

const MAX_CHANGES = 400;
const BLOCK = /\S(?:(?!\n[ \t]*\r?\n)[\s\S])*/g;
const LETTER = /[\p{L}\p{M}\p{N}]/gu;
const WORD_CHAR = /^[\p{L}\p{N}]$/u;
const WORD_START = /^[\p{L}\p{N}]/u;
const WORD_END = /[\p{L}\p{M}\p{N}]$/u;

type Passage = { start: number; source: string };
type Pair = { old: Passage; now: Passage; isWhole: boolean };
type LetterEntry = { index: number; end: number };
type SameLetters = { old: LetterEntry[]; now: LetterEntry[] };
type SameSpan = { start: number; end: number; nowStart: number };
type Place = { from: number; to: number };

type PairIndex = {
	was: VisibleText;
	is: VisibleText;
	sameLetters?: SameLetters | null;
	sameWords?: SameSpan[];
	wasLettersBefore?: Int32Array;
	isLettersBefore?: Int32Array;
	oldTokens?: Map<string, number[]>;
	nowTokens?: Map<string, number[]>;
};

function isWordCodePoint(code: number): boolean {
	if (
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122) ||
		(code >= 48 && code <= 57)
	) {
		return true;
	}
	if (code < 128) return false;
	return WORD_CHAR.test(String.fromCodePoint(code));
}

function prevCodePointStart(text: string, pos: number, min: number): number {
	const i = pos - 1;
	if (i > min) {
		const lo = text.charCodeAt(i);
		const hi = text.charCodeAt(i - 1);
		if (lo >= 0xdc00 && lo <= 0xdfff && hi >= 0xd800 && hi <= 0xdbff)
			return i - 1;
	}
	return i;
}

function nextCodePointEnd(text: string, pos: number, max: number): number {
	const code = text.codePointAt(pos) ?? 0;
	return code > 0xffff && pos + 2 <= max ? pos + 2 : pos + 1;
}

function hasWordBeforeOrNoWord(
	text: string,
	spanStart: number,
	from: number,
	checkNoWord: boolean,
): boolean {
	if (from <= spanStart) return checkNoWord;
	let pos = prevCodePointStart(text, from, spanStart);
	if (isWordCodePoint(text.codePointAt(pos) ?? 0)) return false;
	while (pos > spanStart) {
		const prev = prevCodePointStart(text, pos, spanStart);
		if (isWordCodePoint(text.codePointAt(prev) ?? 0)) return true;
		pos = prev;
	}
	return checkNoWord;
}

function hasWordAfter(text: string, to: number, spanEnd: number): boolean {
	if (to >= spanEnd) return false;
	if (isWordCodePoint(text.codePointAt(to) ?? 0)) return false;
	let pos = nextCodePointEnd(text, to, spanEnd);
	while (pos < spanEnd) {
		if (isWordCodePoint(text.codePointAt(pos) ?? 0)) return true;
		pos = nextCodePointEnd(text, pos, spanEnd);
	}
	return false;
}

function computeSameLetters(old: string, now: string): SameLetters | null {
	const oldEntries: LetterEntry[] = [];
	const oldChars: string[] = [];
	for (const match of old.matchAll(LETTER)) {
		const index = match.index;
		const value = match[0];
		oldEntries.push({ index, end: index + value.length });
		oldChars.push(value);
	}
	const nowEntries: LetterEntry[] = [];
	const nowChars: string[] = [];
	for (const match of now.matchAll(LETTER)) {
		const index = match.index;
		const value = match[0];
		nowEntries.push({ index, end: index + value.length });
		nowChars.push(value);
	}
	if (oldChars.join("") !== nowChars.join("")) return null;
	return { old: oldEntries, now: nowEntries };
}

function firstLetterAtOrAfter(
	entries: readonly LetterEntry[],
	offset: number,
): number {
	let lo = 0;
	let hi = entries.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if ((entries[mid]?.index ?? 0) >= offset) hi = mid;
		else lo = mid + 1;
	}
	return lo < entries.length ? lo : -1;
}

function lastLetterBefore(
	entries: readonly LetterEntry[],
	offset: number,
): number {
	let lo = 0;
	let hi = entries.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if ((entries[mid]?.index ?? 0) < offset) lo = mid + 1;
		else hi = mid;
	}
	return lo - 1;
}

function withSameLetters(
	old: string,
	now: string,
	letters: SameLetters,
	{ from, to }: Range,
): Range | null {
	const first = firstLetterAtOrAfter(letters.old, from);
	const last = lastLetterBefore(letters.old, to);
	if (first < 0 || last < first) return null;
	const start = letters.now[first];
	const end = letters.now[last];
	const oldFirst = letters.old[first];
	const oldLast = letters.old[last];
	if (!start || !end || !oldFirst || !oldLast) return null;
	const oldStart = oldFirst.index;
	const oldEnd = oldLast.end;
	const nowEnd = end.end;
	const before = old.slice(from, oldStart);
	const after = old.slice(oldEnd, to);
	return {
		from:
			start.index >= before.length &&
			now.startsWith(before, start.index - before.length)
				? start.index - before.length
				: start.index,
		to: now.startsWith(after, nowEnd) ? nowEnd + after.length : nowEnd,
	};
}

function computeSameWords(old: string, now: string): SameSpan[] {
	const spans: SameSpan[] = [];
	let start = 0;
	let nowStart = 0;
	for (const part of diffWordsWithSpace(old, now, {
		maxEditLength: MAX_CHANGES,
	}) ?? []) {
		const { length } = part.value;
		if (!part.added && !part.removed) {
			spans.push({ start, end: start + length, nowStart });
		}
		if (!part.added) start += length;
		if (!part.removed) nowStart += length;
	}
	return spans;
}

function findSpanContaining(
	spans: readonly SameSpan[],
	from: number,
	to: number,
): SameSpan | null {
	let lo = 0;
	let hi = spans.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if ((spans[mid]?.start ?? 0) <= from) lo = mid + 1;
		else hi = mid;
	}
	const span = spans[lo - 1];
	return span && span.start <= from && to <= span.end ? span : null;
}

function withSameWords(
	old: string,
	spans: readonly SameSpan[],
	{ from, to }: Range,
): Range | null {
	const span = findSpanContaining(spans, from, to);
	if (!span) return null;
	const isKnown =
		hasWordBeforeOrNoWord(
			old,
			span.start,
			from,
			span.start === 0 && span.nowStart === 0,
		) || hasWordAfter(old, to, span.end);
	const delta = span.nowStart - span.start;
	return isKnown ? { from: from + delta, to: to + delta } : null;
}

function firstPlaceAtOrAfter(places: readonly Place[], offset: number): number {
	let lo = 0;
	let hi = places.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if ((places[mid]?.from ?? 0) >= offset) hi = mid;
		else lo = mid + 1;
	}
	return lo < places.length ? lo : -1;
}

function lastPlaceEndingAtOrBefore(
	places: readonly Place[],
	offset: number,
): number {
	let lo = 0;
	let hi = places.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if ((places[mid]?.to ?? 0) <= offset) lo = mid + 1;
		else hi = mid;
	}
	return lo - 1;
}

function firstPlaceEndingAfter(
	places: readonly Place[],
	offset: number,
): number {
	let lo = 0;
	let hi = places.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if ((places[mid]?.to ?? 0) > offset) hi = mid;
		else lo = mid + 1;
	}
	return lo < places.length ? lo : -1;
}

function buildLettersPrefix(text: string): Int32Array {
	const prefix = new Int32Array(text.length + 1);
	let pos = 0;
	let count = 0;
	for (const match of text.matchAll(LETTER)) {
		const index = match.index;
		const end = index + match[0].length;
		while (pos <= index) {
			prefix[pos] = count;
			pos += 1;
		}
		count += match[0].length;
		while (pos < end) {
			prefix[pos] = count;
			pos += 1;
		}
	}
	while (pos <= text.length) {
		prefix[pos] = count;
		pos += 1;
	}
	return prefix;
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

function lettersBefore(
	visible: VisibleText,
	prefix: Int32Array,
	at: number,
): number {
	const end = firstPlaceEndingAfter(visible.places, at);
	return prefix[end === -1 ? visible.text.length : end] ?? 0;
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
	const nonEmptyPairs = pairs.filter(({ old }) => old.source.length > 0);
	const read = new Map<Passage, VisibleText>();
	const indexed = new Map<Pair, PairIndex>();
	const seen = (passage: Passage, draft: string): VisibleText => {
		const known = read.get(passage) ?? readVisible(passage.source, draft);
		read.set(passage, known);
		return known;
	};
	const indexOf = (pair: Pair): PairIndex => {
		let entry = indexed.get(pair);
		if (!entry) {
			entry = {
				was: seen(pair.old, before),
				is: seen(pair.now, after),
			};
			indexed.set(pair, entry);
		}
		return entry;
	};
	const sameLettersOf = (entry: PairIndex): SameLetters | null => {
		if (entry.sameLetters === undefined) {
			entry.sameLetters = computeSameLetters(entry.was.text, entry.is.text);
		}
		return entry.sameLetters;
	};
	const pairOf = ({ from, to }: Range): Pair | undefined => {
		if (from === 0 && to === 0) {
			return pairs.find(
				({ old }) => old.start <= from && to <= old.start + old.source.length,
			);
		}
		let lo = 0;
		let hi = nonEmptyPairs.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if ((nonEmptyPairs[mid]?.old.start ?? 0) <= from) lo = mid + 1;
			else hi = mid;
		}
		const pair = nonEmptyPairs[lo - 1];
		return pair &&
			pair.old.start <= from &&
			to <= pair.old.start + pair.old.source.length
			? pair
			: undefined;
	};

	const words = (range: Range): Range | null => {
		const pair = pairOf(range);
		if (!pair) return null;
		const { old, now, isWhole } = pair;
		const from = range.from - old.start;
		const to = range.to - old.start;
		if (old.source === now.source)
			return { from: now.start + from, to: now.start + to };
		const entry = indexOf(pair);
		const { was, is } = entry;
		const inside = {
			from: firstPlaceAtOrAfter(was.places, from),
			to: lastPlaceEndingAtOrBefore(was.places, to) + 1,
		};
		if (inside.from === -1 || inside.to <= inside.from) return null;
		const letters = sameLettersOf(entry);
		let found: Range | null = null;
		if (letters) {
			found = withSameLetters(was.text, is.text, letters, inside);
		} else if (isWhole) {
			entry.sameWords ??= computeSameWords(was.text, is.text);
			found = withSameWords(was.text, entry.sameWords, inside);
		}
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
		const entry = indexOf(pair);
		const { was, is } = entry;
		const token = before.slice(range.from, range.to).replace(FLAG_GUARD, "");
		const own = range.to - token.length - old.start;
		entry.oldTokens ??= new Map();
		entry.nowTokens ??= new Map();
		let oldPlaces = entry.oldTokens.get(token);
		if (!oldPlaces) {
			oldPlaces = placesOf(token, old.source);
			entry.oldTokens.set(token, oldPlaces);
		}
		let nowPlaces = entry.nowTokens.get(token);
		if (!nowPlaces) {
			nowPlaces = placesOf(token, now.source);
			entry.nowTokens.set(token, nowPlaces);
		}
		if (sameLettersOf(entry) !== null) {
			entry.wasLettersBefore ??= buildLettersPrefix(was.text);
			entry.isLettersBefore ??= buildLettersPrefix(is.text);
			const wasPrefix = entry.wasLettersBefore;
			const isPrefix = entry.isLettersBefore;
			const count = lettersBefore(was, wasPrefix, own);
			oldPlaces = oldPlaces.filter(
				(at) => lettersBefore(was, wasPrefix, at) === count,
			);
			nowPlaces = nowPlaces.filter(
				(at) => lettersBefore(is, isPrefix, at) === count,
			);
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
