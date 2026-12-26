import { describe, expect, it } from "vitest";

import { safeReplacements } from "./safe-replacement";

function replaced(markdown: string, words: string, text: string) {
	const from = markdown.indexOf(words);
	const safe = safeReplacements(markdown)({
		from,
		to: from + words.length,
		text,
	});
	return safe
		? markdown.slice(0, safe.from) + safe.text + markdown.slice(safe.to)
		: null;
}

describe("safeReplacements", () => {
	it.each([
		["Read teh book.", "teh", "the", "Read the book."],
		["Do it in **order** to win.", "in **order** to", "to", "Do it to win."],
		["The _the_ cat.", "The _the", "The", null],
		["A **very** good day.", "very", "", null],
		["A [very](https://a.b) good day.", " [very", "", null],
		["A **big very** day.", " very", "", "A **big** day."],
		["Good **day,** then.", ",", ", ", null],
		[
			"Hold the [the][ref] cat.\n\n[ref]: https://a.b",
			"the [the",
			"the",
			"Hold [the][ref] cat.\n\n[ref]: https://a.b",
		],
		[
			"First.\n\n- the **the** cat\n- second",
			"the **the",
			"the",
			"First.\n\n- **the** cat\n- second",
		],
	])("in %j replaces %j with %j", (markdown, words, text, expected) => {
		expect(replaced(markdown, words, text)).toBe(expected);
	});
});
