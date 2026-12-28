import { describe, expect, it } from "vitest";

import { applyAcceptedHunks, diffRuns, groupHunks } from "@/lib/history/diff";
import { joinTyped } from "@/lib/history/join-typed";
import { normalizeMarkdown } from "@/lib/markdown";
import {
	type BranchMerge,
	conflictHunks,
	mergeBranch,
	textEdits,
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

	it("keeps word-level conflicts intact on documents larger than 32 KiB", () => {
		const pad = Array.from(
			{ length: 700 },
			(_, i) => `Paragraph line ${i} with unique content.\n`,
		).join("");
		const base = `retesting\n${pad}tail line.\n`;
		const current = `testing\n${pad}tail line A.\n`;
		const branch = `retestings\n${pad}tail line B.\n`;
		const small = mergeBranch(
			"retesting\ntail line.\n",
			"testing\ntail line A.\n",
			"retestings\ntail line B.\n",
		);
		const big = mergeBranch(base, current, branch);
		expect(big.markdown.split("\n")[0]).toBe(small.markdown.split("\n")[0]);
		expect(big.conflicts).toHaveLength(small.conflicts.length);
	});

	it("falls back to line diff without false conflicts when a block over 16 lines moves", () => {
		const lines = Array.from(
			{ length: 800 },
			(_, i) =>
				`Line number ${i} containing distinct words alpha_${i} beta_${i}.\n`,
		);
		const base = lines.join("");
		const moved = [...lines];
		const block = moved.splice(10, 20);
		moved.splice(580, 0, ...block);
		const current = moved.join("");
		const branchLines = [...lines];
		branchLines[300] =
			branchLines[300]?.replace("alpha_300", "ALPHA_EDITED_300") ?? "";
		const edits = textEdits(base, current);
		const merged = mergeBranch(base, current, branchLines.join(""));
		expect(edits.length).toBeLessThan(10);
		expect(merged.conflicts).toEqual([]);
		expect(merged.markdown).toContain("ALPHA_EDITED_300");
	});

	it("keeps untouched canonical Markdown paragraphs intact when 10 paragraphs move", () => {
		const paras = Array.from(
			{ length: 600 },
			(_, i) =>
				`Paragraph number ${i} containing distinct words alpha${i} beta${i}.`,
		);
		const base = normalizeMarkdown(paras.join("\n\n"));
		const moved = [...paras];
		const block = moved.splice(10, 10);
		moved.splice(400, 0, ...block);
		const theirs = normalizeMarkdown(moved.join("\n\n"));
		const mine = normalizeMarkdown(
			paras
				.map((p, i) =>
					i === 150 ? p.replace("alpha150", "ALPHAEDITED150") : p,
				)
				.join("\n\n"),
		);

		const merged = mergeBranch(base, theirs, mine);
		expect(merged.conflicts).toEqual([]);
		const joined = joinTyped(base, theirs, mine);
		const joinedParas = joined.markdown.split("\n\n");
		expect(
			joinedParas.find((p) => p.includes("Paragraph number 150")),
		).toContain("ALPHAEDITED150");
		expect(
			joinedParas.find((p) => p.includes("Paragraph number 160")),
		).toContain("alpha160");
	});

	it("keeps untouched canonical Markdown paragraphs intact when 10 paragraphs are pasted with a later edit", () => {
		const paras = Array.from(
			{ length: 600 },
			(_, i) =>
				`Paragraph number ${i} containing distinct words alpha${i} beta${i}.`,
		);
		const base = normalizeMarkdown(paras.join("\n\n"));
		const pasted = Array.from(
			{ length: 10 },
			(_, i) => `New pasted paragraph ${i}.`,
		);
		const pasteArr = [...paras.slice(0, 10), ...pasted, ...paras.slice(10)];
		pasteArr[560] = pasteArr[560]?.replace("alpha550", "alpha550fixed") ?? "";
		const theirs = normalizeMarkdown(pasteArr.join("\n\n"));
		const mine = normalizeMarkdown(
			paras
				.map((p, i) =>
					i === 150 ? p.replace("alpha150", "ALPHAEDITED150") : p,
				)
				.join("\n\n"),
		);

		expect(textEdits(base, theirs).length).toBeLessThan(10);
		const joined = joinTyped(base, theirs, mine);
		const joinedParas = joined.markdown.split("\n\n");
		expect(
			joinedParas.find((p) => p.includes("Paragraph number 150")),
		).toContain("ALPHAEDITED150");
		expect(
			joinedParas.find((p) => p.includes("Paragraph number 140")),
		).toContain("alpha140");
	});

	it.each([
		[
			"periodic dividers and list items",
			5,
			10,
			152,
			162,
			(i: number) =>
				i % 5 === 0
					? "---\n\n- item"
					: `Paragraph ${i} with realistic prose length and unique tokens alpha${i} beta${i} gamma${i} delta${i}.`,
		],
		[
			"periodic fenced code blocks",
			4,
			12,
			151,
			163,
			(i: number) =>
				i % 4 === 0
					? "```ts\nconst x = 1;\n```"
					: `Paragraph ${i} with realistic prose length and unique tokens alpha${i} beta${i} gamma${i} delta${i}.`,
		],
		[
			"periodic headings",
			3,
			12,
			151,
			163,
			(i: number) =>
				i % 3 === 0
					? "## Section"
					: `Paragraph ${i} with realistic prose length and unique tokens alpha${i} beta${i} gamma${i} delta${i}.`,
		],
	])("does not splice concurrent edits into shifted paragraphs on 600-paragraph docs with %s", (_label, _period, moveCount, editedIndex, shiftedIndex, makeBlock) => {
		const paras = Array.from({ length: 600 }, (_, i) => makeBlock(i));
		const base = normalizeMarkdown(paras.join("\n\n"));
		const moved = [...paras];
		const block = moved.splice(8, moveCount);
		moved.splice(360, 0, ...block);
		const theirs = normalizeMarkdown(moved.join("\n\n"));
		const token = `alpha${editedIndex}`;
		const editedToken = `ALPHAEDITED${editedIndex}`;
		const mine = normalizeMarkdown(
			paras
				.map((p, i) => (i === editedIndex ? p.replace(token, editedToken) : p))
				.join("\n\n"),
		);

		expect(textEdits(base, theirs).length).toBe(2);
		expect(mergeBranch(base, theirs, mine).conflicts).toEqual([]);
		const joined = joinTyped(base, theirs, mine);
		const joinedParas = joined.markdown.split("\n\n");
		expect(
			joinedParas.find((p) => p.includes(`Paragraph ${editedIndex} `)),
		).toContain(editedToken);
		expect(
			joinedParas.find((p) => p.includes(`Paragraph ${shiftedIndex} `)),
		).toContain(`alpha${shiftedIndex}`);
		expect(joinedParas.filter((p) => p.includes(editedToken))).toHaveLength(1);
	});
});
