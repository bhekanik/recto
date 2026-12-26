import type { Nodes } from "mdast";
import { expect, it } from "vitest";

import {
	adding,
	choosing,
	removingRanges,
	replacing,
} from "@/lib/writing/edits";
import {
	emptyWritingState,
	validateWritingState,
	type WritingState,
} from "@/lib/writing/state";
import { parseMarkdown } from "./parse";

const ROUNDS = 150;

type Token = { source: string; shown: string; marks: string };
type Cut = { from: number; to: number; first: number; last: number };

function randomFrom(seed: number) {
	let state = seed;
	return (limit: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return (state >>> 8) % limit;
	};
}

const LETTERS = ["a", "b", "c", "d", "é", ".", ")", "(", "!"];
const WRITTEN = [
	["&amp;", "&"],
	["\\*", "*"],
	["\\_", "_"],
	["&copy;", "©"],
	["\\\\", "\\"],
];
const DELIMITERS = [
	["**", "**", "strong"],
	["_", "_", "emphasis"],
	["*", "*", "emphasis"],
	["~~", "~~", "delete"],
	["[", "](https://x.example/1)", "link https://x.example/1"],
	["[", "](https://x.example/2 'Two')", "link https://x.example/2"],
	["[", "][id]", "link id"],
];

function randomDraft(random: (limit: number) => number): Token[] {
	const tokens: Token[] = [];
	const syntax = (source: string) =>
		tokens.push({ source, shown: "", marks: "" });
	const word = (marks: string) => {
		for (let left = 1 + random(4); left > 0; left--) {
			const [source = "", shown = ""] = random(9)
				? [LETTERS[random(6)], LETTERS[0]].fill(
						LETTERS[random(random(4) ? 5 : 9)],
					)
				: (WRITTEN[random(WRITTEN.length)] ?? []);
			tokens.push({ source, shown, marks });
		}
	};
	const code = (marks: string) => {
		const fence = random(2) ? "``" : "`";
		syntax(fence);
		const texts =
			fence === "``" ? ["a", "b", "`c`", "d"] : ["a", "b", "\\", "*"];
		for (let left = 1 + random(3); left > 0; left--) {
			for (const shown of ["a", ...(texts[random(4)] ?? ""), "b"])
				tokens.push({ source: shown, shown, marks: `${marks}<inlineCode>` });
			if (left > 1) syntax(" ");
		}
		syntax(fence);
	};
	const inline = (marks: string, depth: number, breaks: string) => {
		for (let left = 1 + random(4); left > 0; left--) {
			const mark = DELIMITERS[random(DELIMITERS.length)] ?? [];
			const [open = "", close = "", name = ""] = mark;
			const kind = random(8);
			const isUsed =
				marks.includes(name.split(" ")[0] ?? "") ||
				(name === "emphasis" && marks.includes("strong"));
			if (kind < 2 && depth > 0 && !isUsed) {
				syntax(open);
				inline(`${marks}<${name}>`, depth - 1, breaks);
				syntax(close);
			} else if (kind === 2) code(marks);
			else word(marks);
			if (left > 1) syntax(random(9) ? " " : breaks);
		}
	};
	const blocks = [
		["", "\n"],
		["", "\n"],
		["# ", " "],
		["> ", "\n> "],
		["- ", "\n  "],
		["1. ", "\n   "],
		["  - ", "\n    "],
		["- a\n  - ", "\n    "],
	];
	for (let left = 1 + random(3); left > 0; left--) {
		const [lead = "", breaks = ""] = blocks[random(blocks.length)] ?? [];
		if (lead.includes("a")) {
			syntax("- ");
			tokens.push({ source: "a", shown: "a", marks: "" });
			syntax("\n  - ");
		} else syntax(lead);
		inline("", 3, breaks);
		syntax(/^ *(?:-|1\.) $/.test(lead) && random(2) ? "\n" : "\n\n");
	}
	syntax("[id]: https://x.example/3\n");
	return tokens;
}

function sourceOf(tokens: readonly Token[]): string {
	return tokens.map(({ source }) => source).join("");
}

function shownBy(tokens: readonly Token[]): string[] {
	return tokens
		.filter(({ shown }) => shown)
		.map(
			({ shown, marks }) =>
				`${shown}${[...(marks.match(/<[^>]+>/g) ?? [])].sort().join("")}`,
		);
}

function shownIn(markdown: string): string[] {
	const shown: string[] = [];
	const walk = (node: Nodes, marks: string[]) => {
		const name =
			node.type === "link"
				? `<link ${node.url}>`
				: node.type === "linkReference"
					? `<link ${node.identifier}>`
					: `<${node.type}>`;
		const isMark = /strong|emphasis|delete|link|inlineCode/.test(name);
		const around = isMark ? [...marks, name].sort() : marks;
		if ("value" in node)
			for (const character of node.value.replace(/\s/g, ""))
				shown.push(character + around.join(""));
		if ("children" in node)
			for (const child of node.children) walk(child, around);
	};
	walk(parseMarkdown(markdown), []);
	return shown;
}

function randomRanges(
	tokens: readonly Token[],
	random: (limit: number) => number,
	most: number,
) {
	const seen = tokens.flatMap(({ shown }, index) => (shown ? [index] : []));
	const ranges: Cut[] = [];
	let next = 0;
	const start = random(Math.max(1, seen.length - 4));
	for (let at = start; at < seen.length && ranges.length < most; ) {
		const end = Math.min(seen.length - 1, at + random(random(3) ? 6 : 18));
		let [first, last] = [seen[at] ?? 0, seen[end] ?? 0];
		const isFree = (index: number) =>
			index >= next &&
			tokens[index]?.shown === "" &&
			!/^\s*(?:$|[#>-]|1\.)/.test(tokens[index]?.source ?? "");
		while (random(2) && isFree(first - 1)) first--;
		while (random(2) && isFree(last + 1)) last++;
		const from = sourceOf(tokens.slice(0, first)).length;
		const to = sourceOf(tokens.slice(0, last + 1)).length;
		ranges.push({ from, to, first, last });
		next = last + 1;
		at = end + 2 + random(8);
	}
	return ranges;
}

function crowdedRanges(
	tokens: readonly Token[],
	random: (limit: number) => number,
): Cut[] {
	const seen = tokens.flatMap(({ shown }, index) => (shown ? [index] : []));
	const offsetOf = (index: number) => sourceOf(tokens.slice(0, index)).length;
	const isInline = (index: number) =>
		tokens[index]?.shown === "" && !tokens[index]?.source.includes("\n");
	const ranges: Cut[] = [];
	let first = seen[random(seen.length)] ?? 0;
	for (let left = 2 + random(4); left > 0 && first < tokens.length; left--) {
		const start = seen.findIndex((index) => index >= first);
		if (start === -1) break;
		const end = start + random(random(3) ? 5 : 40);
		let last = seen[Math.min(seen.length - 1, end)] ?? first;
		while (random(3) && isInline(last + 1)) last++;
		ranges.push({
			from: offsetOf(first),
			to: offsetOf(last + 1),
			first,
			last,
		});
		const next = [
			last + 1,
			first + random(last - first + 1),
			last + 2,
			seen[start + 1 + random(12)] ?? tokens.length,
		];
		first = next[random(4)] ?? tokens.length;
	}
	return ranges.sort((one, other) => one.from - other.from);
}

function isCutBy(ranges: readonly Cut[], index: number): boolean {
	return ranges.some(({ first, last }) => first <= index && index <= last);
}

function stateAround(
	tokens: readonly Token[],
	ranges: readonly Cut[],
): WritingState {
	const untouched = tokens.flatMap(({ shown, source }, index) => {
		const location = sourceOf(tokens.slice(0, index)).length;
		return shown && !isCutBy(ranges, index)
			? [{ id: `${index}`, location, length: source.length, source }]
			: [];
	});
	const ghosts = untouched
		.filter((_, index) => index % 3 === 0)
		.map(({ source, ...ghost }) => ghost);
	const alternatives = untouched
		.filter((_, index) => index % 3 === 1)
		.map(({ source, ...place }) => ({
			...place,
			scope: "word" as const,
			candidates: [{ id: "now", text: source, author: "human" as const }],
			activeId: "now",
			detached: false,
		}));
	return { version: 1, ghosts, alternatives };
}

function expectOnlyCut(
	tokens: readonly Token[],
	ranges: readonly Cut[],
	state: WritingState,
	cut: { state: WritingState; markdown: string },
	cause: string,
) {
	const left = tokens.filter((_, index) => !isCutBy(ranges, index));
	expect(shownIn(cut.markdown), cause).toEqual(shownBy(left));
	const kept = (from: WritingState, draft: string) =>
		[...from.ghosts, ...from.alternatives].map(({ location, length }) =>
			draft.slice(location, location + length),
		);
	expect(kept(cut.state, cut.markdown), cause).toEqual(
		kept(state, sourceOf(tokens)),
	);
	expect(validateWritingState(cut.state, cut.markdown), cause).toEqual(
		cut.state,
	);
	expect(cut.state.alternatives.some(({ detached }) => detached)).toBe(false);
}

function draftsFrom(seed: number, rounds: number) {
	const random = randomFrom(seed);
	const drafts: { tokens: Token[]; markdown: string }[] = [];
	while (drafts.length < rounds) {
		const tokens = randomDraft(random);
		const markdown = sourceOf(tokens);
		if (shownIn(markdown).join() === shownBy(tokens).join())
			drafts.push({ tokens, markdown });
	}
	return { random, drafts };
}

it.each([1, 2, 3])("cuts only the marked words (seed %i)", (seed) => {
	const { random, drafts } = draftsFrom(seed, ROUNDS);
	let refused = 0;
	for (const { tokens, markdown } of drafts) {
		const ranges = randomRanges(tokens, random, 1 + random(5));
		const state = stateAround(tokens, ranges);
		const cut = removingRanges(state, markdown, ranges);
		const pending = ranges.map(({ from, to }, index) => ({
			id: `cut ${index}`,
			location: from,
			length: to - from,
		}));
		let single: typeof cut = {
			state: { ...state, ghosts: [...state.ghosts, ...pending] },
			markdown,
		};
		for (const { id } of pending.toReversed()) {
			const next = single?.state.ghosts.find((ghost) => ghost.id === id);
			if (!single || !next) break;
			const range = { from: next.location, to: next.location + next.length };
			single = replacing(single.state, single.markdown, range, "");
		}
		const cause = JSON.stringify({ markdown, ranges, cut: cut?.markdown });
		expect(cut, cause).toEqual(single);
		if (!cut) {
			refused++;
			continue;
		}
		expectOnlyCut(tokens, ranges, state, cut, cause);
	}
	expect(refused).toBeLessThan(15);
});

it.each([
	1, 2, 3,
])("cuts ranges that touch, overlap or cross blocks (seed %i)", (seed) => {
	const { random, drafts } = draftsFrom(seed, ROUNDS);
	let refused = 0;
	for (const { tokens, markdown } of drafts) {
		const ranges = crowdedRanges(tokens, random);
		const state = stateAround(tokens, ranges);
		const cut = removingRanges(state, markdown, ranges);
		const cause = JSON.stringify({ markdown, ranges, cut: cut?.markdown });
		if (cut) expectOnlyCut(tokens, ranges, state, cut, cause);
		else refused++;
	}
	expect(refused).toBeLessThan(15);
});

it.each([1, 2, 3])("goes to a wording and back (seed %i)", (seed) => {
	const { random, drafts } = draftsFrom(seed, ROUNDS);
	let refused = 0;
	for (const { tokens, markdown } of drafts) {
		const [range] = randomRanges(tokens, random, 1);
		if (!range) continue;
		let id = 0;
		const wording = ["Hi", "new words", "(so)", "**Hey**"][random(4)] ?? "";
		const state = adding(
			emptyWritingState(),
			wording,
			"human",
			"sentence",
			range.from,
			range.to,
			markdown,
			() => `id${++id}`,
		);
		const group = state?.alternatives[0];
		const [original, other] = group?.candidates ?? [];
		if (!state || !group || !original || !other) throw new Error("No wording");
		const there = choosing(state, other.id, group.id, markdown);
		if (!there) {
			refused++;
			continue;
		}
		const back = choosing(there.state, original.id, group.id, there.markdown);
		const cause = JSON.stringify({
			markdown,
			range,
			there: there.markdown,
			back: back?.markdown,
		});
		expect(validateWritingState(there.state, there.markdown), cause).toEqual(
			there.state,
		);
		const shown = shownIn(there.markdown);
		const before = shownBy(tokens.slice(0, range.first));
		const after = shownBy(tokens.slice(range.last + 1));
		expect(shown.slice(0, before.length), cause).toEqual(before);
		expect(shown.slice(shown.length - after.length), cause).toEqual(after);
		expect(back?.markdown, cause).toBe(markdown);
		expect(back && validateWritingState(back.state, markdown), cause).toEqual(
			back?.state,
		);
	}
	expect(refused).toBeLessThan(15);
});
