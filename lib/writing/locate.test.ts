import { describe, expect, it } from "vitest";

import { contextOf, markLocator } from "./locate";
import type { WritingMark } from "./marks";

function mark(markdown: string, phrase: string, nth = 0): WritingMark {
	let from = markdown.indexOf(phrase);
	for (let i = 0; i < nth; i++) from = markdown.indexOf(phrase, from + 1);
	const to = from + phrase.length;
	return {
		from,
		to,
		kind: "lab-metaphor",
		text: phrase,
		context: contextOf(markdown, from, to),
	};
}

const seen = (runs: { text: string; pos: number }[], found: WritingMark) => {
	const range = markLocator(runs)(found);
	return range && [range.from, range.to];
};

describe("finding a Markdown passage in the rich editor", () => {
	it("tells repeated words apart by what surrounds them", () => {
		const text = "A big ape saw the gap. Then the gap closed.";
		const runs = [{ text, pos: 1 }];
		expect(seen(runs, mark(text, "gap"))).toEqual([19, 22]);
		expect(seen(runs, mark(text, "gap", 1))).toEqual([33, 36]);
	});

	it("reads past formatting, link addresses and flags", () => {
		const markdown =
			"See the [**blank** slate](https://a.test/slate)<!--flag: slate--> to fill.";
		const runs = [
			{ text: "See the ", pos: 1 },
			{ text: "blank", pos: 9 },
			{ text: " slate", pos: 14 },
			{ text: " to fill.", pos: 21 },
		];
		expect(seen(runs, mark(markdown, "**blank** slate"))).toEqual([9, 20]);
		expect(seen(runs, mark(markdown, "fill"))).toEqual([25, 29]);
	});

	it("reads past the numbers of a list", () => {
		const markdown = "1. Two pillars.\n2. Two pillars hold.\n3. Done.";
		const runs = [
			{ text: "Two pillars.", pos: 3 },
			{ text: "Two pillars hold.", pos: 19 },
			{ text: "Done.", pos: 40 },
		];
		expect(seen(runs, mark(markdown, "Two pillars", 1))).toEqual([19, 30]);
		expect(seen(runs, mark(markdown, "Two pillars hold."))).toEqual([19, 36]);
	});

	it.each([
		["He called it “a **pillar**.”", "“a **pillar**.”", "a pillar.”"],
		["A [pillar](https://a.b/c_(d)). An end.", "pillar", "pillar"],
		["Is it a pillar? It is.", "pillar?", "pillar?"],
	])("in %j, covers the closing punctuation of the mark", (markdown, phrase, covered) => {
		const text = markdown.replace(/\]\(.*?\)\)|\*\*|\[/g, "");
		const place = seen([{ text, pos: 0 }], mark(markdown, phrase));
		expect(text.slice(...(place ?? [0, 0]))).toBe(covered);
	});

	it("draws nothing rather than a guess", () => {
		const other = mark("Mind the gap here", "gap");
		expect(seen([{ text: "Unrelated: gap, gap.", pos: 0 }], other)).toBeNull();
		expect(seen([{ text: "No such word.", pos: 0 }], other)).toBeNull();
	});
});
