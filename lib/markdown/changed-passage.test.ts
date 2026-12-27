import { describe, expect, it } from "vitest";

import { CORPUS_CASES } from "./corpus/cases";
import { headerOf } from "./header";
import { normalizeMarkdown } from "./normalize";
import { parseMarkdown, readTree } from "./parse";
import { stringifyMdast } from "./serialize";

const SEEDS = 40;

const BLOCKS = [
	"Words, **bold** and [a link](https://a.example).",
	"“Quoted,” she said.",
	"*Slanted* words\nover two lines.",
	"## Title",
	"Title\n===",
	"| A | B |\n| - | - |\n| 1 | 2 |",
	"- a\n- b",
	"- a\n\n- b\n\n  c",
	"* other list",
	"1. a\n2. b",
	"> a\n> - b",
	"```js\nconst a = 1;\n\nlet b = 2;\n```",
	"- ```\n  code\n\n  more\n  ```",
	"<!-- a\n\nb -->",
	"<div>\na\n\nb\n</div>",
	"    code\n\n    more",
	"---",
	"[ref] and [^1], https://b.example",
	"[ref]: https://r.example",
	"[^1]: A note\n\n    more",
	"Ends in a line&#xA;",
	"Émile écrit. 日本語も。",
];

const TYPED = [
	"a",
	" ",
	"\n",
	"\n\n",
	"- ",
	"* ",
	"> ",
	"# ",
	"```",
	"```\n",
	"---\n",
	"---\ntitle: T\n---\n",
	"<!--",
	"-->",
	"[ref]",
	"[ref]: https://r.example\n",
	"    ",
	"**",
	"|",
	"\n\nNew words.\n\n",
	"\r\n",
	"\t",
];

const HEADERS = [
	"",
	"---\ntitle: A\n\nsubtitle: B\n---\n\n",
	"---\n\n",
	"\n\n",
];

function seeded(seed: number) {
	let state = seed;
	const next = () => {
		state = (state * 1664525 + 1013904223) % 4294967296;
		return state / 4294967296;
	};
	const below = (end: number) => Math.floor(next() * end);
	const pick = <T>(from: readonly T[]): T => from[below(from.length)] as T;
	return { below, pick };
}

function edit(text: string, { below, pick }: ReturnType<typeof seeded>) {
	const from = below(text.length + 1);
	switch (below(5)) {
		case 0:
			return text.slice(0, from) + text.slice(from + below(4));
		case 1:
			return text.slice(0, from) + text.slice(from + below(60));
		case 2: {
			const gap = text.indexOf("\n\n", from);
			const at = gap < 0 ? text.length : gap + 2;
			return `${text.slice(0, at)}${pick(BLOCKS)}\n\n${text.slice(at)}`;
		}
		default:
			return text.slice(0, from) + pick(TYPED) + text.slice(from);
	}
}

function expectSameAsWhole(text: string) {
	const whole = parseMarkdown(text);
	expect(JSON.stringify(readTree(text)), JSON.stringify(text)).toBe(
		JSON.stringify(whole),
	);
	const written = stringifyMdast(whole);
	expect(normalizeMarkdown(text), JSON.stringify(text)).toBe(written);
	return written;
}

describe("a text read after an edit is the text read whole", () => {
	it.each([
		["\n", false],
		["\r\n", false],
		["\n", true],
	])("through random edits, with %j line ends, saved: %s", (eol, isSaved) => {
		for (let seed = 1; seed <= SEEDS; seed += 1) {
			const random = seeded(seed);
			const blocks = Array.from({ length: 12 }, () => random.pick(BLOCKS));
			let text = `${random.pick(HEADERS)}${blocks.join("\n\n")}\n`;
			if (eol === "\r\n") text = text.replaceAll("\n", eol);
			for (let step = 0; step < 14; step += 1) {
				const written = expectSameAsWhole(text);
				text = edit(isSaved ? written : text, random);
			}
		}
	});

	it("in every corpus document", () => {
		for (const { input } of CORPUS_CASES) {
			for (const at of [0, input.indexOf("\n") + 1, input.length >> 1]) {
				expectSameAsWhole(`${input}\n\nAbove.\n\nLast words.\n`);
				expectSameAsWhole(
					`${input.slice(0, at)}word${input.slice(at)}\n\nAbove.\n\nLast words.\n`,
				);
			}
		}
	});

	it("when a rule far down turns the start into a header", () => {
		expectSameAsWhole("---\n\ntitle: A\n\nWords.\n\nMore words.\n\nLast.\n");
		expectSameAsWhole(
			"---\n\ntitle: A\n\nWords.\n\nMore words.\n---\n\nLast.\n",
		);
		expectSameAsWhole("---\n\ntitle: A\n\nWords.\n\nMore words.\n\nLast.\n");
	});
});

it.each([
	"---\ntitle: A\n---\n\nWords.\n",
	"---\r\ntitle: A\r\n---\r\n\r\nWords.\r\n",
	"---\rtitle: A\r---\rWords.",
	"---\ntitle: A\n--- \t\nWords.\n",
	"---  \n---\nWords.\n",
	"---\ntitle: A\n----\n---\n\nLast.\n",
	"---\ntitle: A\n ---\n---",
	"---\ntitle: A\n",
	"----\ntitle: A\n---\n",
	"---x\ntitle: A\n---\n",
])("finds the header of %j as a read of the whole text does", (markdown) => {
	const [first] = parseMarkdown(markdown).children;
	const end = first?.type === "yaml" ? first.position?.end.offset : 0;
	expect(headerOf(markdown).length).toBe(end);
});
