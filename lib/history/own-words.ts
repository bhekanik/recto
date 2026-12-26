import { type Range, textEdits } from "@/lib/review/merge";

/** Text on screen, and the parts of it that this window put there. */
export type OwnWords = { text: string; own: Range[] };

const HAS_WORDS = /[\p{L}\p{N}\p{So}]/u;

const overlap = (a: Range, b: Range): Range[] => {
	const from = Math.max(a.from, b.from);
	const to = Math.min(a.to, b.to);
	return from < to ? [{ from, to }] : [];
};

const count = (text: string, part: string) => text.split(part).length - 1;

/** The own parts of `after`, and the own text of `before` that an edit took out. */
function follow(before: OwnWords, after: string, isOwnEdit: boolean) {
	const own: Range[] = [];
	const removed: string[] = [];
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
			for (const part of overlap(range, { from, to })) {
				removed.push(before.text.slice(part.from, part.to).trim());
			}
		}
		if (isOwnEdit && insert !== "") {
			own.push({ from: from + shift, to: from + shift + insert.length });
		}
		at = to;
		shift += insert.length - (to - from);
	}
	keep({ from: at, to: before.text.length });
	return { words: { text: after, own }, removed };
}

/**
 * Follow the words of this window when text from elsewhere replaces what it
 * shows. Everything that changed between `last`, the last text from elsewhere,
 * and `shown` is this window's own. A word that only moved did not leave.
 */
export function replaceShown(last: OwnWords, shown: string, next: string) {
	const { words: before } = follow(last, shown, true);
	const { words, removed } = follow(before, next, false);
	const isOwnTextGone = removed.some(
		(text) => HAS_WORDS.test(text) && count(next, text) < count(shown, text),
	);
	return { words, isOwnTextGone };
}
