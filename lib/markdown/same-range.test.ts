import type { Nodes } from "mdast";
import { describe, expect, it } from "vitest";

import { CORPUS_CASES } from "./corpus/cases";
import { normalizeMarkdown, parseMarkdown, stringifyMdast } from "./index";
import { readTree } from "./parse";
import { rangeFinder } from "./same-range";
import { writtenBlocks } from "./serialize";
import { lettersOf } from "./visible-text";

const TYPED = [
	"Set max_retry_count, see [draft] and 2 * 3. Keep this. Cut me now. Tail.",
	"Heading line.\n\n\n\n\nKeep this. Cut me now. Tail.",
	"| a_b | b |\n|:------------|------------:|\n| c | d_e f |\n\nKeep this. Cut me now.",
	"Title_one here\n=====\n\n* first *item* a_b\n* second __item__\n\n~~~\ncode_a\n~~~\n\nKeep & this.",
	"Read https://a.example/x_y_z today. Keep this.\n\n1) one a_b\n2) two",
	"> quoted a_b\nlazy line\n\n    indented code\n\nCaf\u00e9 \ud83d\ude00 a_b 2 * 3 &amp; &copy; tail",
	"---\ntitle: a_b\n---\n\n\nBody a_b with *stress* here. Same same same a_b same.",
	"Rule above\n\n***\n\n[link_a](https://x.example/a_b) and ![alt_a](u_v.png) end a_b.\n\n\n",
];
const DRAFTS = [...TYPED, ...CORPUS_CASES.map(({ input }) => input)];
const MARKERS = ["Zq9", " Zq9 "];
const ADDRESS_ENTITY_OR_NUMBER =
	/<?(?:https?:\/\/|www\.)[^\s)]+|&\w+;|^ *\d+[.)] |([\p{L}\p{N}]+)/gmu;

const LINK_ADDRESS = /\]\([^)]*\)/g;

type Range = { from: number; to: number };

function randomFrom(seed: number): (limit: number) => number {
	let state = seed;
	return (limit) => {
		state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
		return state % limit;
	};
}

function replaced(text: string, { from, to }: Range, marker: string) {
	return normalizeMarkdown(text.slice(0, from) + marker + text.slice(to));
}

function lettersAround(text: string, { from, to }: Range) {
	return [text.slice(0, from), text.slice(from, to), text.slice(to)]
		.map((part) => lettersOf(part.replace(LINK_ADDRESS, "")))
		.join("|");
}

function withoutOuterSpace(text: string, { from, to }: Range): Range {
	const selected = text.slice(from, to);
	const words = selected.trim();
	const start = words ? from + selected.indexOf(words) : from;
	return { from: start, to: words ? start + words.length : to };
}

function isSameText(shown: string, range: Range, wanted: string, match: Range) {
	return [range, withoutOuterSpace(shown, range)].some(
		(selected) =>
			lettersAround(shown, selected) === lettersAround(wanted, match) ||
			MARKERS.some(
				(marker) =>
					replaced(shown, selected, marker) === replaced(wanted, match, marker),
			),
	);
}

function rangesIn(ranges: Range[], shown: string, wanted: string) {
	const find = rangeFinder(shown, wanted);
	return ranges.map((range) => find(range));
}

describe("rangeFinder", () => {
	it("finds exactly the selected text in the other form, or refuses", () => {
		const pick = randomFrom(7);
		let found = 0;
		const wrong: string[] = [];
		for (const typed of DRAFTS) {
			const tidied = normalizeMarkdown(typed);
			for (const [shown, wanted] of [
				[typed, tidied],
				[tidied, typed],
			] as const) {
				const find = rangeFinder(shown, wanted);
				for (let round = 0; round < 60; round++) {
					const one = pick(shown.length + 1);
					const other = pick(8) === 0 ? one : pick(shown.length + 1);
					const range = {
						from: Math.min(one, other),
						to: Math.max(one, other),
					};
					const match = find(range);
					if (!match) continue;
					found += 1;
					if (!isSameText(shown, range, wanted, match))
						wrong.push(
							JSON.stringify([
								shown.slice(range.from, range.to),
								wanted.slice(match.from, match.to),
							]),
						);
				}
			}
		}
		expect(wrong).toEqual([]);
		expect(found).toBeGreaterThan(2_000);
	});

	it.each([
		["up to a marked word", "Set a_b. ", "Set a\\_b. "],
		["a marked word", "*stress*", "_stress_"],
		["whole lines", "* one a_b\n* two\n\n\n", "- one a\\_b\n- two\n\n"],
	])("finds %s", (_, selected, expected) => {
		const typed = "Set a_b. *stress* here.\n\n\n* one a_b\n* two\n\n\nEnd.";
		const tidied = normalizeMarkdown(typed);
		const from = typed.indexOf(selected);
		const match = rangeFinder(
			typed,
			tidied,
		)({ from, to: from + selected.length });
		expect(match && tidied.slice(match.from, match.to)).toBe(expected);
	});

	it.each([
		[
			"the indentation of a code block",
			"    first\n\n    second\n",
			"    first",
		],
		["indentation inside a code block", "* a\n\n      code\n\n\n", "  code"],
		["half of a hard break", "Line one  \nLine two\n", "Line one "],
	])("refuses a selection that starts or ends in %s", (_, typed, selected) => {
		const from = typed.indexOf(selected);
		const range = { from, to: from + selected.length };
		const find = rangeFinder(typed, normalizeMarkdown(typed));
		expect(find(range)).toBeNull();
		expect(find(range, true)).not.toBeNull();
	});

	it.each([
		["the line break under a heading", "Same\n====\n", "Same\n", "Same"],
		["a whole hard break", "One  \nTwo\n", "One  \n", "One\\\n"],
	])("finds a selection with %s", (_, typed, selected, expected) => {
		const tidied = normalizeMarkdown(typed);
		const match = rangeFinder(typed, tidied)({ from: 0, to: selected.length });
		expect(match && tidied.slice(match.from, match.to)).toBe(expected);
	});

	it("gives written blocks the places a parser gives them", () => {
		const placesIn = (
			node: Nodes,
			placeOf: (node: Nodes) => unknown,
		): unknown[] =>
			"children" in node
				? node.children.flatMap((child: Nodes) =>
						placeOf(child)
							? [[child.type, placeOf(child)], ...placesIn(child, placeOf)]
							: [],
					)
				: [];
		for (const draft of DRAFTS) {
			const root = parseMarkdown(draft);
			const markdown = stringifyMdast(root);
			const written = placesIn(root, (node) =>
				writtenBlocks(root)?.placeOf(node),
			);
			const isBlock = new Set(written.map((place) => JSON.stringify(place)));
			const read = placesIn(parseMarkdown(markdown), ({ position }) => ({
				from: position?.start.offset,
				to: position?.end.offset,
			}));
			expect(
				read.filter((place) => isBlock.has(JSON.stringify(place))),
			).toEqual(written);
		}
	});

	it("gives the same range with a warm and a cold cache", () => {
		const pick = randomFrom(11);
		const more = [
			"Text[^1].\n\n[^1]: | a_b | b |\n    | - | - |\n    | 1 | two_word |\n",
			"Para 1 *em*.\n\nPara 2 [ref_target][id] and *word*.\n\n[id]: https://x.example\n",
		];
		const different: string[] = [];
		for (const typed of [...DRAFTS, ...more, ...more, ...more]) {
			const ranges = Array.from({ length: 40 }, () => {
				const from = pick(typed.length);
				return { from, to: from + 1 + pick(typed.length - from) };
			});
			const read = () => {
				const tidied = normalizeMarkdown(typed);
				return { tidied, matches: rangesIn(ranges, typed, tidied) };
			};
			const { tidied, matches } = read();
			for (const other of ["a", "b", "c"]) {
				readTree(other);
				rangeFinder(other, `${other}\n`);
			}
			rangesIn(ranges, typed, tidied).forEach((match, index) => {
				if (JSON.stringify(match) !== JSON.stringify(matches[index]))
					different.push(
						JSON.stringify([typed, ranges[index], matches[index], match]),
					);
			});
		}
		expect(different).toEqual([]);
	});

	it("never refuses a whole word outside an address", () => {
		const refused: string[] = [];
		for (const typed of DRAFTS) {
			const find = rangeFinder(typed, normalizeMarkdown(typed));
			const tidied = normalizeMarkdown(typed);
			for (const { index, 1: word } of typed.matchAll(
				ADDRESS_ENTITY_OR_NUMBER,
			)) {
				if (!word) continue;
				const match = find({ from: index, to: index + word.length });
				if (!match || tidied.slice(match.from, match.to) !== word)
					refused.push(`${word} in ${JSON.stringify(typed)}`);
			}
		}
		expect(refused).toEqual([]);
	});
});
