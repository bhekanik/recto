import type { WritingMark } from "./marks";

export type TextRun = { text: string; pos: number };
type Letters = { text: string; positions: number[] };

const UNSEEN =
	/\]\((?:[^()\n]|\([^()\n]*\))*\)|\]\[[^\]\n]*\]|<!--[\s\S]*?-->|&(?:#x?[\da-f]+|[a-z][a-z\d]*);|^[ \t>]*\d{1,9}[.)][ \t]/gim;
const LETTER = /[\p{L}\p{N}]/u;
const NOT_LETTERS = /[^\p{L}\p{N}]+/gu;
const CONTEXT = 60;

export function contextOf(
	markdown: string,
	from: number,
	to: number,
): NonNullable<WritingMark["context"]> {
	return {
		before: markdown.slice(Math.max(0, from - CONTEXT), from),
		after: markdown.slice(to, to + CONTEXT),
	};
}

function lettersIn(markdown: string): string {
	return markdown.replace(UNSEEN, " ").replace(NOT_LETTERS, "");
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
			: { from, to: last + 1 };
	};
}
