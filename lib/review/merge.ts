import { diffLines, diffWordsWithSpace } from "diff";
import {
	type DiffGranularity,
	type DiffRun,
	groupHunks,
} from "../history/diff";
import type { TextPatch } from "../history/patch";

type Range = { from: number; to: number };

export type MergeConflict = { current: Range; merged: Range };

export type BranchMerge = {
	markdown: string;
	conflicts: MergeConflict[];
};

type SlidingEdit = TextPatch & { slideFrom: number; slideTo: number };

const MAX_EDIT_LENGTH = 1000;
const MAX_PREVIEW_EDIT_LENGTH = 2500;

export function textEdits(before: string, after: string): TextPatch[] {
	if (before === after) return [];
	const options = { maxEditLength: MAX_EDIT_LENGTH };
	const changes =
		diffWordsWithSpace(before, after, options) ??
		diffLines(before, after, options);
	if (!changes) return [{ from: 0, to: before.length, insert: after }];
	const edits: TextPatch[] = [];
	let offset = 0;
	let open: TextPatch | null = null;
	for (const change of changes) {
		if (!change.added && !change.removed) {
			offset += change.value.length;
			open = null;
			continue;
		}
		if (!open) {
			open = { from: offset, to: offset, insert: "" };
			edits.push(open);
		}
		if (change.added) {
			open.insert += change.value;
		} else {
			offset += change.value.length;
			open.to = offset;
		}
	}
	return edits;
}

function withSlide(text: string, edits: TextPatch[]): SlidingEdit[] {
	return edits.map((edit, i) => {
		const floor = edits[i - 1]?.to ?? 0;
		const ceiling = edits[i + 1]?.from ?? text.length;
		const moved =
			edit.insert === "" ? text.slice(edit.from, edit.to) : edit.insert;
		let slideFrom = edit.from;
		let slideTo = edit.to;
		if (edit.insert === "" || edit.from === edit.to) {
			const size = moved.length;
			for (
				let step = 0;
				slideFrom > floor &&
				text[slideFrom - 1] === moved[size - 1 - (step % size)];
				step++
			) {
				slideFrom--;
			}
			for (
				let step = 0;
				slideTo < ceiling && text[slideTo] === moved[step % size];
				step++
			) {
				slideTo++;
			}
		}
		return { ...edit, slideFrom, slideTo };
	});
}

function touches(a: Range, b: Range): boolean {
	return a.from <= b.to && b.from <= a.to;
}

function collides(ours: SlidingEdit, theirs: SlidingEdit): boolean {
	if (
		ours.from === theirs.from &&
		ours.to === theirs.to &&
		ours.insert === theirs.insert
	) {
		return false;
	}
	return (
		touches(ours, theirs) ||
		(ours.slideFrom < theirs.slideTo && theirs.slideFrom < ours.slideTo)
	);
}

function changedRanges(ours: SlidingEdit[], theirs: SlidingEdit[]): Range[] {
	const ranges: Range[] = [...ours, ...theirs].map(({ from, to }) => ({
		from,
		to,
	}));
	let first = 0;
	for (const own of ours) {
		while (
			first < theirs.length &&
			(theirs[first]?.slideTo ?? 0) < own.slideFrom
		) {
			first++;
		}
		for (let i = first; i < theirs.length; i++) {
			const other = theirs[i];
			if (!other || other.slideFrom > own.slideTo) break;
			if (collides(own, other)) {
				ranges.push({
					from: Math.min(own.from, other.from),
					to: Math.max(own.to, other.to),
				});
			}
		}
	}
	ranges.sort((a, b) => a.from - b.from || a.to - b.to);
	const joined: Range[] = [];
	for (const range of ranges) {
		const last = joined.at(-1);
		if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
		else joined.push({ ...range });
	}
	return joined;
}

function render(base: string, range: Range, edits: TextPatch[]): string {
	let out = "";
	let cursor = range.from;
	for (const edit of edits) {
		out += base.slice(cursor, edit.from) + edit.insert;
		cursor = edit.to;
	}
	return out + base.slice(cursor, range.to);
}

export function mergeBranch(
	base: string,
	current: string,
	branch: string,
): BranchMerge {
	if (current === base || current === branch) {
		return { markdown: branch, conflicts: [] };
	}
	const ours = withSlide(base, textEdits(base, current));
	const theirs = withSlide(base, textEdits(base, branch));
	const conflicts: MergeConflict[] = [];
	let markdown = "";
	let currentOffset = 0;
	let cursor = 0;
	let nextOurs = 0;
	let nextTheirs = 0;
	for (const range of changedRanges(ours, theirs)) {
		const unchanged = base.slice(cursor, range.from);
		markdown += unchanged;
		currentOffset += unchanged.length;
		cursor = range.to;

		const firstOurs = nextOurs;
		while ((ours[nextOurs]?.from ?? Infinity) <= range.to) nextOurs++;
		const firstTheirs = nextTheirs;
		while ((theirs[nextTheirs]?.from ?? Infinity) <= range.to) nextTheirs++;

		const own = render(base, range, ours.slice(firstOurs, nextOurs));
		const other = render(base, range, theirs.slice(firstTheirs, nextTheirs));
		const text = nextTheirs > firstTheirs ? other : own;
		if (nextOurs > firstOurs && text !== own) {
			conflicts.push({
				current: { from: currentOffset, to: currentOffset + own.length },
				merged: { from: markdown.length, to: markdown.length + text.length },
			});
		}
		markdown += text;
		currentOffset += own.length;
	}
	markdown += base.slice(cursor);
	return { markdown, conflicts: markdown === current ? [] : conflicts };
}

export function previewRuns(
	current: string,
	merged: string,
	granularity: DiffGranularity,
): DiffRun[] | null {
	const options = { maxEditLength: MAX_PREVIEW_EDIT_LENGTH };
	const changes =
		granularity === "word"
			? diffWordsWithSpace(current, merged, options)
			: diffLines(current, merged, options);
	if (!changes) return null;
	return changes.map(({ added, removed, value }) => ({
		type: added ? "add" : removed ? "del" : "same",
		text: value,
	}));
}

export function conflictHunks(
	current: string,
	runs: DiffRun[],
	conflicts: MergeConflict[],
): number[] {
	const hunks = groupHunks(runs);
	if (conflicts.length === 0) return [];
	const edits: TextPatch[] = [];
	const mergedRanges: Range[] = [];
	let currentOffset = 0;
	let mergedOffset = 0;
	let run = 0;
	const advance = (until: number): string => {
		let added = "";
		for (; run < until; run++) {
			const { type, text } = runs[run] ?? { type: "same", text: "" };
			if (type !== "add") currentOffset += text.length;
			if (type !== "del") mergedOffset += text.length;
			if (type === "add") added += text;
		}
		return added;
	};
	for (const hunk of hunks) {
		advance(hunk.runIndices[0] ?? 0);
		const from = currentOffset;
		const mergedFrom = mergedOffset;
		const insert = advance((hunk.runIndices.at(-1) ?? 0) + 1);
		edits.push({ from, to: currentOffset, insert });
		mergedRanges.push({ from: mergedFrom, to: mergedOffset });
	}
	const marked = new Set<number>();
	const sliding = withSlide(current, edits);
	for (const conflict of conflicts) {
		let found = false;
		sliding.forEach((edit, index) => {
			const merged = mergedRanges[index];
			if (
				touches({ from: edit.slideFrom, to: edit.slideTo }, conflict.current) ||
				(merged && touches(merged, conflict.merged))
			) {
				marked.add(index);
				found = true;
			}
		});
		if (!found) return hunks.map((hunk) => hunk.index);
	}
	return [...marked].sort((a, b) => a - b);
}
