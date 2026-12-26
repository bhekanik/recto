import type { WritingMark } from "./marks";

export type TextRun = { text: string; pos: number };
type Letters = { text: string; positions: number[] };

const UNSEEN = /\]\([^)\n]*\)|<!--[\s\S]*?-->|^[ \t>]*\d{1,9}[.)][ \t]/gm;
const LETTER = /[\p{L}\p{N}]/u;
const MARKUP = /[*_~`\\\]]/g;
const CONTEXT = 60;

export function contextOf(
	text: string,
	from: number,
	to: number,
): NonNullable<WritingMark["context"]> {
	return {
		before: text.slice(Math.max(0, from - CONTEXT), from),
		after: text.slice(to, to + CONTEXT),
	};
}

function lettersIn(text: string): string {
	return [...text.replace(UNSEEN, " ")]
		.filter((char) => LETTER.test(char))
		.join("");
}

function closingPunctuationOf(text: string): string {
	const plain = text.replace(UNSEEN, "").replace(MARKUP, "");
	return /[^\p{L}\p{N}\s]*$/u.exec(plain)?.[0] ?? "";
}

function readLetters(runs: readonly TextRun[]): Letters {
	let text = "";
	const positions: number[] = [];
	for (const run of runs) {
		let offset = 0;
		for (const char of run.text) {
			if (LETTER.test(char)) {
				text += char;
				for (let unit = 0; unit < char.length; unit++)
					positions.push(run.pos + offset + unit);
			}
			offset += char.length;
		}
	}
	return { text, positions };
}

function agreement(
	letters: string,
	at: number,
	length: number,
	before: string,
	after: string,
): number {
	let left = 0;
	while (
		left < before.length &&
		letters[at - 1 - left] === before[before.length - 1 - left]
	)
		left += 1;
	let right = 0;
	while (right < after.length && letters[at + length + right] === after[right])
		right += 1;
	return left + right;
}

export function markLocator(
	runs: readonly TextRun[],
): (mark: WritingMark) => { from: number; to: number } | null {
	const letters = readLetters(runs);
	const endWith = (closing: string, end: number): number => {
		let at = end;
		for (const char of closing) {
			const run = runs.find(
				({ text, pos }) => pos <= at && at < pos + text.length,
			);
			if (!run?.text.startsWith(char, at - run.pos)) return end;
			at += char.length;
		}
		return at;
	};
	return (mark) => {
		const wanted = lettersIn(mark.text);
		if (!wanted) return null;
		const before = lettersIn(mark.context?.before ?? "");
		const after = lettersIn(mark.context?.after ?? "");
		let best = before || after ? 0 : -1;
		let found = -1;
		let at = letters.text.indexOf(wanted);
		while (at !== -1) {
			const score = agreement(letters.text, at, wanted.length, before, after);
			if (score > best) {
				best = score;
				found = at;
			}
			at = letters.text.indexOf(wanted, at + 1);
		}
		const from = letters.positions[found];
		const last = letters.positions[found + wanted.length - 1];
		return from === undefined || last === undefined
			? null
			: { from, to: endWith(closingPunctuationOf(mark.text), last + 1) };
	};
}
