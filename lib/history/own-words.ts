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

/** The whole words of `text`, or only those that `parts`, in order, touch. */
function wordsOf(text: string, parts?: Range[]): Word[] {
	const plain = text.replace(LAYOUT, (mark) => " ".repeat(mark.length));
	const words: Word[] = [];
	let next = 0;
	for (const { segment, index: from } of segmenter.segment(plain)) {
		const to = from + segment.length;
		if (parts) {
			while ((parts[next]?.to ?? Infinity) <= from) next++;
			const part = parts[next];
			if (!part) break;
			if (part.from >= to) continue;
		}
		if (NO_WORD.test(segment)) continue;
		words.push({ from, to, word: segment.replace(/^_+|_+$/g, "") });
	}
	return words;
}

/** The words that `parts` of `text` touch and that `other` has fewer of. */
function wordsMissing(text: string, parts: Range[], other: string): Word[] {
	if (parts.length === 0) return [];
	const extra = new Map<string, number>();
	const count = (from: string, step: number) => {
		for (const { word } of wordsOf(from)) {
			extra.set(word, (extra.get(word) ?? 0) + step);
		}
	};
	count(text, 1);
	count(other, -1);
	return wordsOf(text, parts).filter(({ word }) => (extra.get(word) ?? 0) > 0);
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
