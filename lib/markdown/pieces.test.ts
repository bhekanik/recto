import type { Root } from "mdast";
import { describe, expect, it } from "vitest";

import { normalizeMarkdown, parseMarkdown } from "@/lib/markdown";
import { normalizePieces, readPieces } from "./pieces";

const withoutPositions = (children: Root["children"]) =>
	JSON.stringify(children, (key, value) =>
		key === "position" ? undefined : value,
	);

function expectSameAsWhole(text: string) {
	const pieces = readPieces(text);
	expect(pieces.map(({ source }) => source).join("")).toBe(text);
	expect(withoutPositions(pieces.flatMap(({ root }) => root.children))).toBe(
		withoutPositions(parseMarkdown(text).children),
	);
	expect(normalizePieces(text)).toBe(normalizeMarkdown(text));
	return pieces.length;
}

const HEADERS = {
	none: "",
	"a header with a blank line": "---\ntitle: A\n\nsubtitle: B\n---\n\n",
	"a rule with no second one": "---\n\n",
	"a byte order mark": "\uFEFF---\ntitle: A\n\nb: c\n---\n\n",
	"blank lines": "\n\n",
};

const BLOCKS = [
	"Words, **bold**.",
	"Title\n===",
	"A | B\n- | -\n1 | 2",
	"- a\n\n- b\n\n  c",
	"- - -\n- ",
	"1. a\n2. b",
	"> a\n> - b",
	"```js\nconst a = 1;\n\nlet b = 2;\n```",
	"~~~\nopen\n\nstill open",
	"- ```\n  open",
	"> <!-- open",
	"<!-- a\n\nb -->",
	"<script>\n\nopen",
	"<div>\na\n\nb\n</div>",
	"    code\n\n    more",
	"Ends in a line&#xA;",
	"[ref] and [^1]",
];

describe("pieces read as the whole text does", () => {
	for (const [name, header] of Object.entries(HEADERS))
		it(`each block before each other block, after ${name}`, () => {
			for (const first of BLOCKS)
				for (const second of BLOCKS)
					expectSameAsWhole(`${header}${first}\n\n${second}\n\nLast words.\n`);
		});

	it("other line ends and spaces between blocks", () => {
		for (const gap of ["\n", "\n\n\n", "\r\n\r\n", "\n \n", "\n\r\n", "\r\r"])
			expectSameAsWhole(`${BLOCKS.join(gap)}${gap}Last words.`);
	});

	it.each([
		"[ref]: https://r.com",
		"[^1]: A note\n\n    more",
	])("%s far below the words that use it", (definition) => {
		expect(
			expectSameAsWhole(`See [ref] and [^1].\n\nMore.\n\n${definition}\n`),
		).toBe(1);
	});

	it("splits the text above and below a long code block", () => {
		const lines = (word: string) =>
			Array.from({ length: 40 }, (_, i) => `${word} ${i}`).join("\n\n");
		const code = `\`\`\`\n${lines("code")}\n\`\`\``;
		const text = `${lines("above")}\n\n${code}\n\n${lines("below")}\n`;
		expect(expectSameAsWhole(text)).toBeGreaterThan(40);
	});
});
