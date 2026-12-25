import { describe, expect, it } from "vitest";

import { applyAcceptedHunks, diffRuns, groupHunks } from "@/lib/history/diff";
import { conflictHunks, mergeBranch } from "./merge";

const TOKENS = ["the ", "cat ", "sat. ", "\n\n", "\r\n", "😀 ", "漢字", "- "];

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 48271) % 2147483647;
		return state / 2147483647;
	};
}

function edited(next: () => number, tokens: string[], mark: string): string {
	const out = [...tokens];
	const count = Math.floor(next() * 4);
	for (let i = 0; i < count; i++) {
		const at = Math.floor(next() * (out.length + 1));
		const kind = next();
		if (kind < 0.5) out.splice(at, 0, `${mark}${i} `);
		else if (kind < 0.75) out.splice(at, 1 + Math.floor(next() * 3));
		else out.splice(at, 1, `${mark}${i} `);
	}
	return out.join("");
}

describe("mergeBranch", () => {
	it("keeps every word the owner wrote outside a conflict, and leaving conflicts out keeps the rest", () => {
		let conflicted = 0;
		for (let seed = 1; seed <= 4000; seed++) {
			const next = random(seed);
			const tokens = Array.from(
				{ length: Math.floor(next() * 25) },
				() => TOKENS[Math.floor(next() * TOKENS.length)] ?? "",
			);
			const base = tokens.join("");
			const current = edited(next, tokens, "own");
			const branch = edited(next, tokens, "rev");

			expect(mergeBranch(base, base, branch).markdown).toBe(branch);

			const { markdown, conflicts } = mergeBranch(base, current, branch);
			expect(markdown.isWellFormed()).toBe(true);
			const contested = conflicts.map((c) =>
				current.slice(c.current.from, c.current.to),
			);
			for (const word of current.match(/own\d/g) ?? []) {
				if (contested.some((text) => text.includes(word))) continue;
				expect(markdown, `seed ${seed}`).toContain(word);
			}
			if (conflicts.length === 0) continue;
			conflicted++;
			for (const granularity of ["word", "line"] as const) {
				const runs = diffRuns(current, markdown, granularity);
				const marked = conflictHunks(current, runs, conflicts);
				const kept = applyAcceptedHunks(
					runs,
					groupHunks(runs)
						.map((hunk) => hunk.index)
						.filter((index) => !marked.includes(index)),
				);
				for (const text of contested) {
					expect(kept, `seed ${seed} ${granularity}`).toContain(text);
				}
			}
		}
		expect(conflicted).toBeGreaterThan(500);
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
