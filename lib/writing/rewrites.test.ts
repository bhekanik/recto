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

describe("placeOf", () => {
	const rewrites = { passage: "Two.", from: 5, texts: [] };
	it("follows the sentence, and gives up when it is not clear", () => {
		expect(placeOf("One. Two.", rewrites)).toEqual({ from: 5, to: 9 });
		expect(placeOf("Zero. One. Two.", rewrites)).toEqual({ from: 11, to: 15 });
		expect(placeOf("Two. One. Two.", rewrites)).toBeNull();
		expect(placeOf("One. Too.", rewrites)).toBeNull();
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
	])("compares %j with %j", (markdown, text, kept) => {
		const to = markdown.split("\n")[0]?.length ?? 0;
		expect(keepsMarkup(markdown, { from: 0, to }, text)).toBe(kept);
	});

	it("refuses a wording that breaks a table", () => {
		const table = "| A | B |\n| - | - |\n| One thing | Two |";
		const from = table.indexOf("One");
		const range = { from, to: from + "One thing".length };
		expect(keepsMarkup(table, range, "One")).toBe(true);
		expect(keepsMarkup(table, range, "One | x\n\nTwo")).toBe(false);
	});
});
