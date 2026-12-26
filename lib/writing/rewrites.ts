import { wordsAt } from "@/lib/markdown/flag-place";
import type { Range } from "./targets";

export type Rewrites = {
	passage: string;
	from: number;
	texts: string[];
};

export function sentencesAt(
	markdown: string,
	at: number,
	length: number,
): Range | null {
	const block = wordsAt(markdown, { from: at, to: at + 1 });
	if (!block) return null;
	const prose = markdown.slice(block.from, block.to).replaceAll("\n", " ");
	const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
	const covered = [...segmenter.segment(prose)]
		.map(({ index, segment }) => ({
			from: block.from + index,
			to: block.from + index + segment.trimEnd().length,
			end: block.from + index + segment.length,
		}))
		.filter(({ from, end }) => from < at + Math.max(1, length) && end > at);
	const first = covered[0];
	const last = covered.at(-1);
	return first && last && last.to > first.from
		? { from: first.from, to: last.to }
		: null;
}

export function placeOf(
	markdown: string,
	rewrites: Pick<Rewrites, "passage" | "from">,
): Range | null {
	const { passage, from } = rewrites;
	if (markdown.startsWith(passage, from))
		return { from, to: from + passage.length };
	const only = markdown.indexOf(passage);
	return only !== -1 && markdown.indexOf(passage, only + 1) === -1
		? { from: only, to: only + passage.length }
		: null;
}
