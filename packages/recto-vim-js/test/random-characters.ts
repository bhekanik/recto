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

function chance(seed: number) {
	let state = seed;
	const below = (limit: number) => {
		state = (Math.imul(state, 1103515245) + 12345) >>> 0;
		return (state >>> 8) % limit;
	};
	const pick = (from: readonly string[]) => from[below(from.length)] ?? "";
	return { below, pick };
}

export function randomCases(seed: number, count: number): RandomCase[] {
	const { below, pick } = chance(seed);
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

/**
 * Rows with a wide character in each place that upstream treats in its own way.
 * An emoji of one surrogate pair and an accent are not here: they have faults of
 * their own (docs/issues/rare-vim-and-header-faults.md).
 */
const VISUAL_WIDE = ["👨‍👩‍👧‍👦", "🇿🇦", "👍🏽", "\u1100\u1161"];
const VISUAL_ROWS = [
	"#",
	"ab #",
	"# ab",
	"a #. b",
	"(a#) b",
	"#a#",
	"b (#",
	"a",
];

const MOTIONS = "h l 2l w 0 $ fa Fa Ta o lo ho".split(" ");
const OBJECTS = "i( a( ib ip ap".split(" ");
const WORDS = "* # iw aw is as 2iw 2aw iwaw awiw".split(" ");
const OPERATORS = "d x <Del> cq<Esc> sq<Esc> y$p yP r- p ~ u U >".split(" ");
/** The commands that give the same result as on plain text. */
const VISUAL = [
	{
		mode: "v",
		rows: 3,
		selections: [...MOTIONS, ...OBJECTS, ...WORDS],
		operators: [...OPERATORS, "D", "Cq<Esc>", "<Esc>x"],
	},
	{
		mode: "V",
		rows: 3,
		selections: [...MOTIONS, ...OBJECTS],
		operators: [...OPERATORS, "D", "Cq<Esc>"],
	},
	{
		mode: "<C-v>",
		rows: 1,
		selections: [...MOTIONS, ...OBJECTS, ...WORDS],
		operators: OPERATORS,
	},
] as const;
/** Upstream counts code units in these, or in a block of several rows. */
const CODE_UNITS = {
	rows: 3,
	selections: [
		...MOTIONS,
		...OBJECTS,
		...WORDS,
		..."iW aW 2iW iWiw i\" a' iwiW 3iw ta e ge E W B b j k jo ko G gg".split(
			" ",
		),
	],
	operators: [...OPERATORS, "D", "Cq<Esc>", "<Esc>x", "d.", "Iq<Esc>", "J"],
};

export function visualCases(seed: number, count: number): RandomCase[] {
	const { below, pick } = chance(seed);
	const row = () => pick(VISUAL_ROWS).replaceAll("#", () => pick(VISUAL_WIDE));
	return Array.from({ length: count }, () => {
		const { mode, ...right } = VISUAL[below(VISUAL.length)] ?? VISUAL[0];
		const rule = below(3) === 0 ? "whole" : "same";
		const commands = rule === "same" ? right : CODE_UNITS;
		const rows = Array.from({ length: 1 + below(commands.rows) }, row);
		const line = below(rows.length);
		const before = charactersOf(rows[line] ?? "");
		return {
			text: rows.join("\n"),
			cursor: [line, before.slice(0, below(before.length)).join("").length],
			keys: `yl${mode}${pick(commands.selections)}${pick(commands.operators)}`,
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
