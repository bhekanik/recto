import { describe, expect, it } from "vitest";

import { applyAcceptedHunks, diffRuns, groupHunks } from "@/lib/history/diff";
import {
	type BranchMerge,
	carryOffset,
	conflictHunks,
	mergeBranch,
} from "./merge";

const TOKENS = ["the ", "cat ", "sat. ", "\n\n", "\r\n", "😀 ", "漢字", "- "];
const REPEATED = ["the ", "cat ", "sat. ", "\n", "a ", "b ", "X "];

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 48271) % 2147483647;
		return state / 2147483647;
	};
}

function edited(
	next: () => number,
	tokens: string[],
	mark: string,
	vocabulary: string[],
): string {
	const out = [...tokens];
	const count = Math.floor(next() * 4);
	for (let i = 0; i < count; i++) {
		const at = Math.floor(next() * (out.length + 1));
		const kind = next();
		const word =
			next() < 0.4
				? (vocabulary[Math.floor(next() * vocabulary.length)] ?? "")
				: `${mark}${i} `;
		if (kind < 0.5) out.splice(at, 0, word);
		else if (kind < 0.75) out.splice(at, 1 + Math.floor(next() * 3));
		else out.splice(at, 1, word);
	}
	return out.join("");
}

function takesOnlyWholeUncontestedChanges(
	current: string,
	merge: BranchMerge,
	result: string,
): boolean {
	const spans = [
		...merge.kept.map((span) => ({ ...span, mergedLength: span.length })),
		...merge.conflicts.map((c) => ({
			current: c.current.from,
			merged: c.merged.from,
			length: c.current.to - c.current.from,
			mergedLength: c.merged.to - c.merged.from,
		})),
		{
			current: current.length,
			merged: merge.markdown.length,
			length: 0,
			mergedLength: 0,
		},
	].sort((a, b) => a.current - b.current || a.merged - b.merged);
	let reachable = new Set([0]);
	let at = { current: 0, merged: 0 };
	const step = (options: string[]) => {
		const next = new Set<number>();
		for (const from of reachable) {
			for (const text of options) {
				if (result.startsWith(text, from)) next.add(from + text.length);
			}
		}
		reachable = next;
	};
	for (const span of spans) {
		step([
			current.slice(at.current, span.current),
			merge.markdown.slice(at.merged, span.merged),
		]);
		step([current.slice(span.current, span.current + span.length)]);
		at = {
			current: span.current + span.length,
			merged: span.merged + span.mergedLength,
		};
	}
	return reachable.has(result.length);
}

describe("mergeBranch", () => {
	it("keeps every word the owner wrote outside a conflict, and unmarked changes never touch a conflict or drop the owner's words", () => {
		let conflicted = 0;
		for (let seed = 1; seed <= 8000; seed++) {
			const next = random(seed);
			const vocabulary = seed % 2 === 0 ? TOKENS : REPEATED;
			const tokens = Array.from(
				{ length: Math.floor(next() * 25) },
				() => vocabulary[Math.floor(next() * vocabulary.length)] ?? "",
			);
			const base = tokens.join("");
			const current = edited(next, tokens, "own", vocabulary);
			const branch = edited(next, tokens, "rev", vocabulary);

			expect(mergeBranch(base, base, branch).markdown).toBe(branch);

			const merge = mergeBranch(base, current, branch);
			const { markdown, conflicts } = merge;
			expect(markdown.isWellFormed()).toBe(true);
			const contested = conflicts.map((c) =>
				current.slice(c.current.from, c.current.to),
			);
			for (const word of current.match(/own\d/g) ?? []) {
				if (contested.some((text) => text.includes(word))) continue;
				expect(markdown, `seed ${seed}`).toContain(word);
			}
			if (conflicts.length > 0) conflicted++;
			for (const granularity of ["word", "line"] as const) {
				const runs = diffRuns(current, markdown, granularity);
				const marked = conflictHunks(runs, merge);
				const free = groupHunks(runs)
					.map((hunk) => hunk.index)
					.filter((index) => !marked.includes(index));
				const where = `seed ${seed} ${granularity}`;
				const all = applyAcceptedHunks(runs, free);
				expect(
					takesOnlyWholeUncontestedChanges(current, merge, all),
					where,
				).toBe(true);
				const some = applyAcceptedHunks(
					runs,
					free.filter(() => next() < 0.5),
				);
				for (const word of new Set(current.match(/own\d/g))) {
					expect(some.split(word).length, where).toBeGreaterThanOrEqual(
						current.split(word).length,
					);
				}
			}
		}
		expect(conflicted).toBeGreaterThan(500);
	});

	it("marks a line change that would take out a repeated line the owner added", () => {
		const current = "Intro.\nDraft: Thanks.\nThanks.\n";
		const merge = mergeBranch(
			"Intro.\nDraft: Thanks.\n",
			current,
			"Intro.\nFinal:\nThanks.\n",
		);
		expect(merge.markdown).toBe("Intro.\nFinal:\nThanks.\nThanks.\n");
		expect(
			conflictHunks(diffRuns(current, merge.markdown, "line"), merge),
		).toEqual([0, 1]);
	});

	it("does not move a suggestion onto the next sentence when the owner deleted its own", () => {
		const { conflicts } = mergeBranch(
			"The cat sat. The dog sat. The cow sat.",
			"The cat sat. The cow sat.",
			"The cat sat. A dog sat. The cow sat.",
		);
		expect(conflicts).toHaveLength(1);
	});

	it("keeps the owner's paragraph when the reviewer rewrote too much for a word diff", () => {
		const text = (word: string) =>
			Array.from({ length: 1500 }, (_, i) => `${word}${i}`).join(" ");
		const base = `Intro.\n${text("a")}\nEnd.\n`;
		const { markdown, conflicts } = mergeBranch(
			base,
			`${base}\nWritten by the owner.\n`,
			`Intro.\n${text("b")}\nEnd.\n`,
		);
		expect(conflicts).toEqual([]);
		expect(markdown).toBe(
			`Intro.\n${text("b")}\nEnd.\n\nWritten by the owner.\n`,
		);
	});
});

describe("mergeBranch keeping what both sides added", () => {
	it.each([
		[
			"at the same place",
			"One.\n",
			"One. Two.\n",
			"One. Six.\n",
			"One. Two. Six.\n",
		],
		["in an empty document", "", "Two\n", "Six\n", "Two\n\nSix\n"],
		[
			"as paragraphs",
			"One\n",
			"One\n\nTwo\n",
			"One\n\nSix\n",
			"One\n\nTwo\n\nSix\n",
		],
		["as list items", "- a\n", "- a\n- b\n", "- a\n- c\n", "- a\n- b\n- c\n"],
		["after text both have", "", "Two more\n", "Two mine\n", "Two more mine\n"],
		["when one finished a word", "St\n", "St six\n", "Start\n", "Start six\n"],
		["around a word the other finished", " a", " b a c", " ab d", " b ab c d"],
		["with no spaces in the script", "漢\n", "漢字\n", "漢語\n", "漢字語\n"],
		[
			"beside a trailing space",
			"x\n",
			"x two&#x20;\n",
			"x six\n",
			"x two six\n",
		],
	])("keeps both %s", (_name, base, current, branch, expected) => {
		const merge = mergeBranch(base, current, branch, undefined, true);
		expect(merge.markdown).toBe(expected);
		expect(merge.conflicts).toEqual([]);
	});

	it.each([
		["finished the same word", "Sta\n", "Start\n", "Stay\n"],
		["changed the same word", "One cat.\n", "One dog.\n", "One cow.\n"],
		[
			"typed on where the other took text out",
			"One two\n",
			"One\n",
			"One two six\n",
		],
	])("keeps the branch and reports it when both %s", (_name, base, current, branch) => {
		const merge = mergeBranch(base, current, branch, undefined, true);
		expect(merge.markdown).toBe(branch);
		expect(merge.conflicts).toHaveLength(1);
	});
});

describe("carryOffset", () => {
	it.each([
		["after an earlier insertion", "one two", "zero one two", 3, 8],
		["before text added right there", "one two", "one two three", 7, 7],
		["after an earlier deletion", "one two three", "one three", 13, 9],
	])("stays beside the same words %s", (_name, before, after, at, expected) => {
		expect(carryOffset(before, after, at)).toBe(expected);
	});
});
