import { describe, expect, it } from "vitest";

import { keepsMarkup } from "@/lib/markdown/same-markup";
import { placeOf, sentencesAt } from "./rewrites";

const at = (markdown: string, words: string, length = words.length) => {
	const range = sentencesAt(markdown, markdown.indexOf(words), length);
	return range && markdown.slice(range.from, range.to);
};

describe("sentencesAt", () => {
	it.each([
		["One here. Two there. Three.", "Two", "Two there."],
		["One here. Two there. Three.", "there", "Two there."],
		["# A big thing\n\nText.", "big", "A big thing"],
		["- One thing. Two things.\n- Three.", "things", "Two things."],
		["| A | B |\n| - | - |\n| One thing | Two |", "thing", "One thing"],
		[
			"Before. Ask Mr. Smith now. After.",
			"Ask Mr. Smith now.",
			"Ask Mr. Smith now.",
		],
		["He saw\nthe thing. Then left.", "thing", "He saw\nthe thing."],
		[
			"Before. *Love Actually* is long. After.",
			"*Love",
			"*Love Actually* is long.",
		],
	])("finds the sentence in %j", (markdown, words, sentence) => {
		expect(at(markdown, words)).toBe(sentence);
	});

	it("finds nothing in code", () => {
		expect(at("```\na thing\n```", "thing")).toBeNull();
	});
});

it("does not split a flag whose note has a full stop", () => {
	const flag = "<!--flag: Check this. Fix it.-->";
	const markdown = `It has various${flag} forms. Next.`;
	expect(at(markdown, "various")).toBe(`It has various${flag} forms.`);
	expect(at(`Mind various things.${flag} Next.`, "various")).toBe(
		`Mind various things.${flag}`,
	);
});

describe("placeOf", () => {
	const draft = "One. Two is here.";
	const place = (after: string, from = 5, before = draft, passage?: string) =>
		placeOf(after, {
			draft: before,
			from,
			passage: passage ?? before.slice(from),
		});

	it("follows the sentence through edits around it", () => {
		expect(place(draft)).toEqual({ from: 5, to: 17 });
		expect(place("New.\n\nOne. Two is here.")).toEqual({ from: 11, to: 23 });
		expect(place("One. Two is here. More.")).toEqual({ from: 5, to: 17 });
		expect(place("One. Too is here.")).toBeNull();
	});

	const same = "Same sentence.";
	it.each([
		["the clicked copy was edited", `${same} ${same}`, `${same} It is new.`],
		["an earlier copy went", `${same} ${same} ${same}`, `${same} ${same}`],
		["a copy came before it", `One. ${same}`, `${same} One. ${same}`],
		[
			"an earlier paragraph went",
			`${same}\n\n${same}\n\n${same}`,
			`${same}\n\n${same}`,
		],
	])("gives up when %s", (_name, before, after) => {
		expect(place(after, before.indexOf(same, 1) || 0, before, same)).toBeNull();
	});

	it.each([
		["a heading got longer", "# A big thing", "# A big thing happened", 2],
		["a clause came first", "It has forms.", "In practice, It has forms.", 0],
	])("gives up when %s", (_name, before, after, from) => {
		expect(place(after, from, before)).toBeNull();
	});
});

describe("keepsMarkup", () => {
	it.each([
		["A [link](https://a.b) here.", "See the [link](https://a.b).", true],
		["A [link](https://a.b) here.", "See the link.", false],
		["A [link][x] here.\n\n[x]: https://a.b", "See the link.", false],
		["A note[^1] here.\n\n[^1]: Yes.", "A note here.", false],
		["Really *big* one.", "Huge one.", true],
		["A plain one.", "- A list", false],
		["A plain one.", "# A heading", false],
		["Mind this.<!--flag: x-->", "Mind it.", false],
		["Has forms[^1].\n\n[^1]: Note.", "Has forms\\[^1].", false],
		[
			"See [docs](https://a.b) for forms[^1].\n\n[^1]: Note.",
			'See [docs](https://a.b "[^1]") for forms.',
			false,
		],
		[
			"A [link][x] has [other](https://b.c) forms.\n\n[x]:\n  https://a.b",
			"A link has [other](https://b.c) forms.",
			false,
		],
		["It has various forms.", "It has `forms.", false],
		["It has various forms.", "It has [forms](https://a.b", false],
		["It takes ~10 various steps.", "*It takes ten steps.", false],
		["It takes ~10 various steps.", "It takes ~10 steps.", true],
		["5 \\* 3 various things.", "*3 things.", false],
		["Read the [guide](https://a.b) now.", "Read the [](https://a.b).", false],
		["![A cat](https://a.b/c.png) here.", "![](https://a.b/c.png)", false],
	])("compares %j with %j", (markdown, text, kept) => {
		const [first = ""] = markdown.split("\n");
		expect(
			keepsMarkup(
				markdown,
				markdown.replace(first, () => text),
			),
		).toBe(kept);
	});

	it("refuses a wording that breaks a table", () => {
		const table = "| A | B |\n| - | - |\n| One thing | Two |";
		const now = (text: string) => table.replace("One thing", text);
		expect(keepsMarkup(table, now("One"))).toBe(true);
		expect(keepsMarkup(table, now("One | x\n\nTwo"))).toBe(false);
	});
});
