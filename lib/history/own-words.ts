import { type Range, textEdits } from "@/lib/review/merge";

/** Text on screen, and the parts of it that this window put there. */
export type OwnWords = { text: string; own: Range[] };

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
/**
 * What Markdown writes around words: the space at an edge, the markers of list
 * items, and the line under a heading.
 */
const LAYOUT =
	/&#x20;|^(?:[ \t>]*(?:[-+*]|\d+[.)])(?=\s|$))+|^[ \t>]*=+[ \t]*$/gm;
/** Spaces, punctuation, and the other marks that Markdown uses. */
const NO_WORD = /^[\s\p{P}`|~<>]*$/u;

const overlap = (a: Range, b: Range): Range[] => {
	const from = Math.max(a.from, b.from);
	const to = Math.min(a.to, b.to);
	return from < to ? [{ from, to }] : [];
};

type Word = Range & { word: string };

function lineBoundedSlice(text: string, parts: Range[]) {
	const firstFrom = parts[0]?.from ?? 0;
	const lastTo = parts[parts.length - 1]?.to ?? text.length;
	const prevNl = firstFrom > 0 ? text.lastIndexOf("\n", firstFrom - 1) : -1;
	const start = prevNl < 0 ? 0 : prevNl + 1;
	const nextNl = text.indexOf("\n", lastTo);
	const end = nextNl < 0 ? text.length : nextNl;
	return { start, slice: text.slice(start, end) };
}

function differingLines(a: string, b: string): [string, string] {
	if (a === b) return ["", ""];
	const limit = Math.min(a.length, b.length);
	let prefix = 0;
	while (prefix < limit && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
		prefix++;
	}
	const prevNl = prefix > 0 ? a.lastIndexOf("\n", prefix - 1) : -1;
	const start = prevNl < 0 ? 0 : prevNl + 1;
	const remaining = limit - start;
	let suffix = 0;
	while (
		suffix < remaining &&
		a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)
	) {
		suffix++;
	}
	let endA = a.length - suffix;
	let endB = b.length - suffix;
	while (
		endA < a.length &&
		endB < b.length &&
		(endA <= start ||
			endB <= start ||
			a.charCodeAt(endA - 1) !== 10 ||
			b.charCodeAt(endB - 1) !== 10)
	) {
		endA++;
		endB++;
	}
	return [a.slice(start, endA), b.slice(start, endB)];
}

function wordsOf(text: string, parts?: Range[]): Word[] {
	if (parts) {
		if (parts.length === 0) return [];
		const words: Word[] = [];
		const lineCache = new Map<string, Word[]>();
		let groupStart = 0;
		for (let i = 0; i < parts.length; i++) {
			const current = parts[i];
			const next = parts[i + 1];
			if (!current) continue;
			const isSameLine =
				next !== undefined &&
				next.from - current.to <= 256 &&
				text.indexOf("\n", current.to) === text.indexOf("\n", next.from);
			if (isSameLine) continue;
			const group = parts.slice(groupStart, i + 1);
			groupStart = i + 1;
			const { start, slice } = lineBoundedSlice(text, group);
			let cached = lineCache.get(slice);
			if (!cached) {
				const plain = slice.replace(LAYOUT, (mark) => " ".repeat(mark.length));
				cached = [];
				for (const { segment, index } of segmenter.segment(plain)) {
					if (NO_WORD.test(segment)) continue;
					cached.push({
						from: index,
						to: index + segment.length,
						word: segment.replace(/^_+|_+$/g, ""),
					});
				}
				lineCache.set(slice, cached);
			}
			let cursor = 0;
			for (const entry of cached) {
				const from = start + entry.from;
				const to = start + entry.to;
				while ((group[cursor]?.to ?? Infinity) <= from) cursor++;
				const part = group[cursor];
				if (!part) break;
				if (part.from >= to) continue;
				words.push({ from, to, word: entry.word });
			}
		}
		return words;
	}
	const plain = text.replace(LAYOUT, (mark) => " ".repeat(mark.length));
	const words: Word[] = [];
	for (const { segment, index: from } of segmenter.segment(plain)) {
		const to = from + segment.length;
		if (NO_WORD.test(segment)) continue;
		words.push({ from, to, word: segment.replace(/^_+|_+$/g, "") });
	}
	return words;
}

function countTargetWords(
	source: string,
	targets: ReadonlySet<string>,
	extra: Map<string, number>,
	step: number,
	lineWordCache: Map<string, string[]>,
): void {
	const lineRanges: Range[] = [];
	for (const target of targets) {
		let pos = source.indexOf(target, 0);
		while (pos !== -1) {
			const prevNl = pos > 0 ? source.lastIndexOf("\n", pos - 1) : -1;
			const lineStart = prevNl < 0 ? 0 : prevNl + 1;
			const nextNl = source.indexOf("\n", pos + target.length);
			const lineEnd = nextNl < 0 ? source.length : nextNl;
			lineRanges.push({ from: lineStart, to: lineEnd });
			pos = source.indexOf(target, lineEnd + 1);
		}
	}
	if (lineRanges.length === 0) return;
	lineRanges.sort((a, b) => a.from - b.from);
	let lastFrom = -1;
	for (const { from, to } of lineRanges) {
		if (from === lastFrom) continue;
		lastFrom = from;
		const line = source.slice(from, to);
		let matched = lineWordCache.get(line);
		if (!matched) {
			matched = [];
			for (const { word } of wordsOf(line)) {
				if (targets.has(word)) matched.push(word);
			}
			lineWordCache.set(line, matched);
		}
		for (const word of matched) {
			extra.set(word, (extra.get(word) ?? 0) + step);
		}
	}
}

function wordsMissing(text: string, parts: Range[], other: string): Word[] {
	if (parts.length === 0) return [];
	const candidates = wordsOf(text, parts);
	if (candidates.length === 0) return [];
	const [left, right] = differingLines(text, other);
	const extra = new Map<string, number>();
	const targets = new Set(candidates.map(({ word }) => word));
	if (targets.size <= 64 && left.length + right.length > 16_384) {
		const lineWordCache = new Map<string, string[]>();
		countTargetWords(left, targets, extra, 1, lineWordCache);
		countTargetWords(right, targets, extra, -1, lineWordCache);
	} else {
		const count = (from: string, step: number) => {
			for (const { word } of wordsOf(from)) {
				extra.set(word, (extra.get(word) ?? 0) + step);
			}
		};
		count(left, 1);
		count(right, -1);
	}
	return candidates.filter(({ word }) => (extra.get(word) ?? 0) > 0);
}

/** Where the own parts of `before` are in `after`, and what the edits changed. */
function follow(before: OwnWords, after: string) {
	const own: Range[] = [];
	const removed: Range[] = [];
	const added: Range[] = [];
	let at = 0;
	let shift = 0;
	const keep = (part: Range) => {
		for (const range of before.own) {
			for (const { from, to } of overlap(range, part)) {
				own.push({ from: from + shift, to: to + shift });
			}
		}
	};
	for (const { from, to, insert } of textEdits(before.text, after)) {
		keep({ from: at, to: from });
		for (const range of before.own) {
			removed.push(...overlap(range, { from, to }));
		}
		if (insert !== "") {
			added.push({ from: from + shift, to: from + shift + insert.length });
		}
		at = to;
		shift += insert.length - (to - from);
	}
	keep({ from: at, to: before.text.length });
	return { own, removed, added };
}

/**
 * Follow the words of this window when text from elsewhere replaces what it
 * shows. A word is this window's own when `shown` has more of it than `last`,
 * the last text from elsewhere. A word that only moved did not leave.
 */
export function replaceShown(last: OwnWords, shown: string, next: string) {
	const typed = follow(last, shown);
	const own = [...typed.own, ...wordsMissing(shown, typed.added, last.text)];
	own.sort((a, b) => a.from - b.from);
	const { own: left, removed } = follow({ text: shown, own }, next);
	return {
		words: { text: next, own: left },
		isOwnTextGone: wordsMissing(shown, removed, next).length > 0,
	};
}
