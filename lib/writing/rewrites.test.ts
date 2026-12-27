import { describe, expect, it } from "vitest";

import { fittingRewrites, sentencesAt } from "./rewrites";

const at = (markdown: string, words: string, length = words.length) => {
	const from = markdown.indexOf(words);
	const range = sentencesAt(markdown, { from, to: from + length });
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
		[
			"One. A ![cat](https://a.b/c.png) with a big hat. Two.",
			"big",
			"A ![cat](https://a.b/c.png) with a big hat.",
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

describe("where there is no rewrite", () => {
	const isRefused = (markdown: string, words: string, passage: string) => {
		const from = markdown.indexOf(passage);
		const range = { from, to: from + passage.length };
		return (
			at(markdown, words) === null &&
			fittingRewrites(markdown, range, ["It has forms."]).length === 0
		);
	};

	it.each([
		"\uFEFFIt has various forms. Second sentence is very long <!--flag: Keep.-->",
		"\uFEFFIt has various forms. Second sentence is very long `ok`",
	])("is a draft that starts with a byte order mark: %j", (markdown) => {
		expect(isRefused(markdown, "very", markdown.slice(23, -1))).toBe(true);
		expect(isRefused(markdown, "various", "It has various forms.")).toBe(true);
	});

	it.each([
		"[^1]: It has various forms.",
		"[^1]: One.\n\n    - It has various forms.",
	])("is a footnote definition: %j", (note) => {
		const markdown = `Text[^1].\n\n${note}\n`;
		expect(isRefused(markdown, "various", "It has various forms.")).toBe(true);
		expect(at(markdown, "Text")).toBe("Text[^1].");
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

describe("fittingRewrites", () => {
	const DEFINITIONS =
		"\n\n[x]: https://a.b\n\n[X y]: https://b.c\n\n[^1]: Note.\n";
	const isOffered = (passage: string, text: string, draft?: string) => {
		const markdown = draft ?? `${passage}${DEFINITIONS}`;
		const from = markdown.indexOf(passage);
		const range = { from, to: from + passage.length };
		return fittingRewrites(markdown, range, [text]).length === 1;
	};

	it.each([
		["A [link](https://a.b) here.", "See the [page](https://a.b)."],
		["A [link][x] here.", "See the [page][x]."],
		["A [link][x  Y] here.", "See the [page][x  Y]."],
		["A note[^1] here.", "It is here[^1]."],
		["Really *big* one.", "Huge one."],
		["Really **big** one.", "A **huge** one."],
		["It takes ~10 various steps.", "It takes ~10 steps."],
		["Mind this<!--flag: x--> thing.", "Mind it.<!--flag: x-->"],
		["Use snake_case in various ways.", "In several ways, use snake_case."],
		["Call foo_bar, and various helpers.", "Call foo_bar and other helpers."],
		["It takes (~10) various steps.", "It takes ~10 steps."],
		["We use user_id in various places.", "User_id appears in several places."],
		["The answer is 2*3, which has various uses.", "The answer is 2*3."],
		[
			"The widget_id has various bugs.",
			"There are bugs in the widget_id's logic.",
		],
	])("offers for %j the wording %j", (passage, text) => {
		expect(isOffered(passage, text)).toBe(true);
	});

	it.each([
		["A [link](https://a.b) here.", "See the link."],
		["A [link][x] here.", "See the link."],
		["A [link][x] here.", "See the [link][X y]."],
		["A [link](https://a.b) here.", "See the [link](https://a.c)."],
		["A note[^1] here.", "A note here."],
		["A plain one.", "- A list"],
		["A plain one.", "# A heading"],
		["[Note] It has various forms.", "[^a]: It has forms."],
		["[Note] It has various forms.", "[a]: forms"],
		["It has various forms.", "It has forms.\n\nSecond paragraph."],
		["Mind this.<!--flag: x-->", "Mind it."],
		["Has forms[^1].", "Has forms\\[^1]."],
		[
			"See [docs](https://a.b) for forms[^1].",
			'See [docs](https://a.b "[^1]").',
		],
		["Run `cmd` for various things.", "Run cmd for things."],
		["It has various forms.", "It has `forms."],
		["It has various forms.", "It has [forms](https://a.b"],
		["It has various forms.", "It has [x]."],
		["It takes ~10 various steps.", "*It takes ten steps."],
		["Really *big* one.", "Really *big one."],
		["5 \\* 3 various things.", "*3 things."],
		["Not \\*so\\* big.", "*So* big."],
		["Read the [guide](https://a.b) now.", "Read the [](https://a.b)."],
		["Read the [guide](https://a.b) now.", "Read the [\u200B](https://a.b)."],
		["![A cat](https://a.b/c.png) here.", "![](https://a.b/c.png)"],
		["It has various forms.", "It has <!-- forms."],
		["It has various forms.", "It has <a href= forms."],
		["It has various forms.", "It has \\ forms."],
		["See [the guide](https://a.b) for reasons.", "See <https://a.b> for it."],
		[
			"See [the guide](https://a.b) and run `cmd` for various reasons.",
			"See [`cmd`](https://a.b) and the guide.",
		],
	])("does not offer for %j the wording %j", (passage, text) => {
		expect(isOffered(passage, text)).toBe(false);
	});

	it("does not offer a wording that breaks a table", () => {
		const table = "| A | B |\n| - | - |\n| One thing | Two |";
		expect(isOffered("One thing", "One", table)).toBe(true);
		expect(isOffered("One thing", "One | x", table)).toBe(false);
	});

	it("reads only the sentence for each wording, also in a long draft", () => {
		const passage = "It has various forms.";
		const prose =
			"A plain sentence with *words*, a [link](https://a.b) and `code`. ";
		for (const filler of [
			`${prose.repeat(6)}\n\n`.repeat(780),
			"あ".repeat(300_000),
		]) {
			const draft = `${passage}\n\n${filler}`;
			const range = { from: 0, to: passage.length };
			fittingRewrites(draft, range, []);
			const started = performance.now();
			const texts = ["It has forms.", "It has many forms.", "It varies."];
			expect(fittingRewrites(draft, range, texts)).toEqual(texts);
			const taken = performance.now() - started;
			expect(taken).toBeLessThan(200);
		}
	});
});
