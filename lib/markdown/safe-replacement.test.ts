import { describe, expect, it, vi } from "vitest";

import * as parser from "./parse";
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
		["Do it in **order** to win.", "in **order** to", "to", null],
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
		["The[^1] the cat.\n\n[^1]: Note.", "The[^1] the", "The", null],
		["The [^1] the cat.\n\n[^1]: Note.", " [^1]", "", null],
		["A cat.\n\n[^teh]: Note.", "teh", "the", null],
		[
			"A cat.[^1]\n\n[^1]: Teh note.",
			"Teh",
			"The",
			"A cat.[^1]\n\n[^1]: The note.",
		],
		["Read [teh][] now.\n\n[teh]: https://a.b", "teh", "the", null],
		["Read [teh] now.\n\n[teh]: https://a.b", "teh", "the", null],
		["See ![teh].\n\n[teh]: https://a.b", "teh", "the", null],
		["Read this.\n\n[teh]: https://a.b", "teh", "the", null],
		["The[^a\\]b] the cat.\n\n[^a\\]b]: Note.", "The[^a\\]b] the", "The", null],
		["The[^a\\_b] the cat.\n\n[^a\\_b]: Note.", "The[^a\\_b] the", "The", null],
		["Sum:\nA | B\n--- | ---\nOne | two", "---", "—", null],
		["| A | B |\n| - | - |\n| the | the |", "the | the", "the", null],
		[
			"| A | B |\n| - | - |\n| the the | c |",
			"the the",
			"the",
			"| A | B |\n| - | - |\n| the | c |",
		],
		["Teh day\n---\n\nEnd.", "---", "—", null],
		["See [x](https://a.b/teh) now.", "teh", "the", null],
		["Teh \\* star.", " \\*", "", "Teh star."],
		["> Read [teh]\n> now.\n\n[teh]: https://a.b", "teh", "the", null],
		[
			"> A test,with *luck*\n> here.",
			",",
			", ",
			"> A test, with *luck*\n> here.",
		],
		[
			"Read [teh][ref] now.\n\n[ref]: https://a.b",
			"teh",
			"the",
			"Read [the][ref] now.\n\n[ref]: https://a.b",
		],
	])("in %j replaces %j with %j", (markdown, words, text, expected) => {
		expect(replaced(markdown, words, text)).toBe(expected);
	});

	it("reads only the paragraph and its own definitions for each fix", () => {
		const count = 300;
		const paragraphs = Array.from(
			{ length: count },
			(_, index) => `Read [teh item][r${index}] and a note[^f${index}] here.`,
		);
		const definitions = paragraphs.map(
			(_, index) => `[r${index}]: https://a.b/${index}\n\n[^f${index}]: Note.`,
		);
		const markdown = [...paragraphs, ...definitions].join("\n\n");
		const parse = vi.spyOn(parser, "parseMarkdown");
		const makeSafe = safeReplacements(markdown);
		for (const { index } of markdown.matchAll(/teh/g))
			expect(makeSafe({ from: index, to: index + 3, text: "the" })).not.toBe(
				null,
			);
		const lengths = parse.mock.calls.map(([source]) => source.length);
		expect(lengths.filter((length) => length > 200)).toEqual([markdown.length]);
		parse.mockRestore();
	});
});
