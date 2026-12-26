import { isInFootnote, wordsAt } from "@/lib/markdown/flag-place";
import { markupKeeper } from "@/lib/markdown/kept-markup";
import { passageIn } from "@/lib/markdown/splice";
import { visibleText } from "@/lib/markdown/visible-text";
import { replacing } from "./edits";
import { emptyWritingState } from "./state";
import type { Range } from "./targets";

const NOT_AN_END = /<!--[\s\S]*?-->|!(?=\[)/g;
const UNBROKEN = "\u2060";
const BYTE_ORDER_MARK = "\uFEFF";

export type Rewrites = {
	documentId: string;
	draft: string;
	passage: string;
	from: number;
	texts: string[];
};

function rewritableAt(markdown: string, range: Range): Range | undefined {
	return markdown.startsWith(BYTE_ORDER_MARK) || isInFootnote(markdown, range)
		? undefined
		: wordsAt(markdown, range);
}

export function sentencesAt(markdown: string, { from, to }: Range) {
	const block = rewritableAt(markdown, { from, to: from + 1 });
	if (!block) return null;
	const prose = markdown
		.slice(block.from, block.to)
		.replace(NOT_AN_END, (mark) => UNBROKEN.repeat(mark.length))
		.replaceAll("\n", " ");
	const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
	const covered = [...segmenter.segment(prose)]
		.map(({ index, segment }) => ({
			from: block.from + index,
			to: block.from + index + segment.trimEnd().length,
			end: block.from + index + segment.length,
		}))
		.filter((sentence) => sentence.from < to && sentence.end > from);
	const first = covered[0];
	const last = covered.at(-1);
	return first && last && last.to > first.from
		? { from: first.from, to: last.to }
		: null;
}

export function fittingRewrites(
	draft: string,
	range: Range,
	texts: readonly string[],
): string[] {
	const block = rewritableAt(draft, range);
	if (!block) return [];
	const keeps = markupKeeper(draft, range, range.from === block.from);
	const before = draft.slice(block.from, range.from);
	const after = draft.slice(range.to, block.to);
	const fitting = texts.filter(keeps).flatMap((text) => {
		const closed = passageIn(before + text + after, {
			from: before.length,
			to: before.length + text.length,
		});
		return visibleText(closed, 0, closed.length) &&
			replacing(emptyWritingState(), draft, range, closed)
			? [closed]
			: [];
	});
	return [...new Set(fitting)];
}
