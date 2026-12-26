/**
 * Random texts with emoji and accents, and the commands to try on them. The web
 * and the bundle suites share them. In `plain` text one letter or symbol stands
 * for each such character, so vim's own arithmetic is right there.
 */

const WIDE = new Map([
	["👨‍👩‍👧‍👦", "☺"],
	["🇿🇦", "☻"],
	["👍🏽", "☹"],
	["🎩", "☼"],
	["e\u0301", "é"],
	["E\u0301", "É"],
	["\u1100\u1161", "가"],
]);
/** No plain "e": an accent that vim leaves behind would join it. */
const CHARACTERS = [
	...["👨‍👩‍👧‍👦", "🇿🇦", "👍🏽", "🎩", "e\u0301", "\u1100\u1161"],
	..."abcd .",
];

/** Commands by what a wide character may change about them. */
const COMMANDS = {
	/** Vim counts characters here: the same result as on plain text. */
	same: [
		..."x X 2x 3X s<Esc> sq<Esc> ~ 3~ D C<Esc> r- 2r- 9r- J dl d2h x. X.".split(
			" ",
		),
		..."ylp yl2p ylP y2lp yllp yll2p yllP yhp xp xlp dlP yll. yl]p yll]p yl[p".split(
			" ",
		),
		..."iq<Esc> aq<Esc> Aq<Esc> Iq<Esc> 3Iq<Esc> oq<Esc> Rq<Esc>".split(" "),
		..."vd vld vlhd vhd v2ld vr- vlr- v~ vl~ v$d vyP vlylp ylvp ylvlp".split(
			" ",
		),
		..."h l 3l 0 $ fa Fb tb Tb ; , yyp yyP ddp ylu xu ylpu".split(" "),
		...["s/./Q/", "s/./Q/g", "s/[^b]*/-/", "s/a/Q/g", "s/b*$/-/"].map(ex),
	],
	/** Word ends, groups and a search that finds nothing: vim deletes no less. */
	kept: [
		..."dw de db cwq<Esc> ciwq<Esc> daw d2w dge dFb dTb dTe dTa dfa dta".split(
			" ",
		),
		...["s/(.)(.)/$2$1/", "s/(.)(.)/$1-$2/g", "s/(e)(.)/$1-$2/g"].map(ex),
		...["s/e/<$&>/g", "s/(a*)/[$1]/", "s/(e)/$1$1/g", "s/(.*)/<$1>/"].map(ex),
	],
	/** Nothing leaves the text. */
	added: [
		..."<C-v>+yp <C-v>+ylp <C-v>+yll2p <C-v>+yP <C-v>+ylP <C-v>+ly$p".split(
			" ",
		),
		..."<C-v>+ly0P <C-v>+y+llp <C-v>+yl]p <C-v>+yl[p <C-v>+ylp. <C-v>-yp".split(
			" ",
		),
		..."<C-v>+$yp <C-v>+Iq<Esc> <C-v>+Aq<Esc> yiwP ywlp".split(" "),
	],
	/** Columns are not those of the plain text, but no character is cut. */
	whole: [
		..."<C-v>+d <C-v>+ld <C-v>+hd <C-v>+r- <C-v>+lr-x <C-v>+c<Esc>".split(" "),
		..."<C-v>+~ <C-v>-d <C-v>+$d <C-v>+dp <C-v>+ldlP".split(" "),
	],
};
type Rule = keyof typeof COMMANDS;
const RULES: readonly Rule[] = ["same", "same", "kept", "added", "whole"];

function ex(command: string): string {
	return `:${command}<CR>`;
}

export type RandomCase = {
	text: string;
	cursor: [number, number];
	keys: string;
	rule: Rule;
};

export function randomCases(seed: number, count: number): RandomCase[] {
	let state = seed;
	const below = (limit: number) => {
		state = (Math.imul(state, 1103515245) + 12345) >>> 0;
		return (state >>> 8) % limit;
	};
	const pick = (from: string[]) => from[below(from.length)] ?? "";
	const row = () =>
		Array.from({ length: 1 + below(7) }, () => pick(CHARACTERS));
	return Array.from({ length: count }, () => {
		const rows = Array.from({ length: 1 + below(3) }, row);
		const line = below(rows.length);
		const before = rows[line]?.slice(0, below(rows[line]?.length ?? 1)) ?? [];
		const rule = RULES[below(RULES.length)] ?? "same";
		return {
			text: rows.map((cells) => cells.join("")).join("\n"),
			cursor: [line, before.join("").length],
			keys: pick(COMMANDS[rule]),
			rule,
		};
	});
}

const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

function charactersOf(text: string): string[] {
	return [...segmenter.segment(text)].map(({ segment }) => segment);
}

export function plain(text: string): string {
	return charactersOf(text)
		.map((character) => WIDE.get(character) ?? character)
		.join("");
}

export function plainCase(text: string, [line, ch]: [number, number]) {
	const before = text.split("\n")[line]?.slice(0, ch) ?? "";
	const cursor: [number, number] = [line, plain(before).length];
	return { text: plain(text), cursor };
}

/** The parts of `text` that are neither a character of ours nor plain. */
export function cutIn(text: string): string[] {
	return charactersOf(text).filter(
		(part) => !WIDE.has(part) && !/^[\n -~]$/.test(part),
	);
}

/** The characters of `text` that `theirs` still has and `ours` does not. */
export function lostIn(text: string, ours: string, theirs: string): string[] {
	const count = (whole: string, wanted: string) =>
		charactersOf(whole).filter((character) => character === wanted).length;
	return [...new Set(charactersOf(text))].filter(
		(character) =>
			!/\s/.test(character) &&
			count(ours, character) <
				Math.min(count(text, character), count(theirs, character)),
	);
}
