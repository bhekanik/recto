import { wordsAt } from "@/lib/markdown/flag-place";
import { followThroughBlocks, isSamePassage } from "./follow";
import type { Range } from "./targets";

const COMMENT = /<!--[\s\S]*?-->/g;
const UNBROKEN = "\u2060";

export type Rewrites = {
	draft: string;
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
	const prose = markdown
		.slice(block.from, block.to)
		.replace(COMMENT, (comment) => UNBROKEN.repeat(comment.length))
		.replaceAll("\n", " ");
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

function copiesOf(passage: string, markdown: string): number[] {
	const copies: number[] = [];
	let at = markdown.indexOf(passage);
	while (at !== -1) {
		copies.push(at);
		at = markdown.indexOf(passage, at + 1);
	}
	return copies;
}

export function placeOf(
	markdown: string,
	{ draft, from, passage }: Omit<Rewrites, "texts">,
): Range | null {
	const range = { from, to: from + passage.length };
	if (markdown === draft) return range;
	const place = followThroughBlocks(draft, markdown).words(range);
	if (!place || !isSamePassage(draft, range, markdown, place)) return null;
	const before = copiesOf(passage, draft);
	const after = copiesOf(passage, markdown);
	if (
		before.length !== after.length ||
		before.indexOf(from) !== after.indexOf(place.from)
	)
		return null;
	const whole = sentencesAt(markdown, place.from, passage.length);
	return whole?.from === place.from && whole.to === place.to ? place : null;
}
