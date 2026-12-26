import { diffLines, diffWordsWithSpace } from "diff";
import type { DiffGranularity, DiffRun } from "../history/diff";
import { computePatch, type TextPatch } from "../history/patch";

type Range = { from: number; to: number };

export type MergeConflict = { current: Range; merged: Range };

type KeptText = {
	current: number;
	merged: number;
	length: number;
	ownerEdit: boolean;
};

export type BranchMerge = {
	markdown: string;
	conflicts: MergeConflict[];
	kept: KeptText[];
};

type SlidingEdit = TextPatch & { slideFrom: number; slideTo: number };

const MAX_EDIT_LENGTH = 1000;
const MAX_PREVIEW_EDIT_LENGTH = 1500;

export function textEdits(
	before: string,
	after: string,
	maxEditLength = MAX_EDIT_LENGTH,
): TextPatch[] {
	if (before === after) return [];
	const options = { maxEditLength };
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

const UNSPACED =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

function isInWord(char: string | undefined): boolean {
	return (
		char !== undefined && /[\p{L}\p{N}_]/u.test(char) && !UNSPACED.test(char)
	);
}

/** The smallest form of an edit, moved off the middle of a word if it can. */
function trimEdit(base: string, edit: TextPatch): TextPatch {
	const patch = computePatch(base.slice(edit.from, edit.to), edit.insert);
	let from = edit.from + patch.from;
	let { insert } = patch;
	if (patch.from !== patch.to) {
		return { from, to: edit.from + patch.to, insert };
	}
	while (
		isInWord(base[from - 1]) &&
		isInWord(base[from]) &&
		base[from - 1] === insert.at(-1)
	) {
		from--;
		insert = base[from] + insert.slice(0, -1);
	}
	return { from, to: from, insert };
}

function sharedStart(a: string[], b: string[]): string[] {
	let length = 0;
	while (length < a.length && a[length] === b[length]) length++;
	const shared = a.slice(0, length);
	return shared.some((token) => /[\p{L}\p{N}]/u.test(token)) ? shared : [];
}

function inOrder(before: string, first: string, second: string): string {
	const start = first.replace(/&#x20;(?=\n*$)/, "");
	const last = start.at(-1);
	if (last === undefined || /^(\s|$)/.test(second)) return start + second;
	if (last === "\n") {
		return `${start}${before.endsWith("\n") ? "" : "\n"}${second}`;
	}
	const isSpaced =
		/\s/.test(last) || (UNSPACED.test(last) && UNSPACED.test(second[0] ?? ""));
	return `${start}${isSpaced ? "" : " "}${second}`;
}

function insertBoth(
	before: string,
	current: string,
	branch: string,
): string | null {
	const tokens = (text: string): string[] =>
		text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[\s\S]/gu) ?? [];
	const start = sharedStart(tokens(current), tokens(branch)).join("");
	let end = sharedStart(
		tokens(current.slice(start.length)).reverse(),
		tokens(branch.slice(start.length)).reverse(),
	)
		.reverse()
		.join("");
	let own = current.slice(start.length, current.length - end.length);
	let other = branch.slice(start.length, branch.length - end.length);
	const place = before + start;
	if (
		!/(^|\n)$/.test(place) &&
		/^[^\n]*\n$/.test(own) &&
		other.endsWith("\n")
	) {
		own = own.slice(0, -1);
		other = other.slice(0, -1);
		end = `\n${end}`;
	}
	const wordEnd = isInWord(place.at(-1))
		? (other.match(/^[\p{L}\p{N}_]+/u)?.[0] ?? "")
		: "";
	if (wordEnd !== "" && isInWord(own[0])) return null;
	const rest = other.slice(wordEnd.length);
	return start + wordEnd + inOrder(place + wordEnd, own, rest) + end;
}

/** Null when `ours` takes text out, or when both changed one word. */
function keepAdditions(
	before: string,
	base: string,
	range: Range,
	ours: TextPatch[],
	theirs: TextPatch[],
): string | null {
	const own = ours.map((edit) => trimEdit(base, edit));
	const other = theirs.map((edit) => trimEdit(base, edit));
	if (own.some(({ from, to }) => from !== to)) return null;
	let text = "";
	let cursor = range.from;
	let last: { edit: TextPatch; isOwn: boolean } | null = null;
	while (own[0] || other[0]) {
		const isOwn = !other[0] || (own[0]?.from ?? Infinity) <= other[0].from;
		const edit = isOwn ? own.shift() : other.shift();
		if (!edit || edit.from < cursor) return null;
		const between = base.slice(cursor, edit.from);
		if (
			last &&
			last.isOwn !== isOwn &&
			[...between].every(isInWord) &&
			isInWord(last.edit.insert.at(-1) ?? base[last.edit.from - 1]) &&
			isInWord(edit.insert[0] ?? base[edit.to])
		) {
			return null;
		}
		text += between;
		cursor = edit.to;
		if (isOwn && other[0]?.from === edit.from && other[0].to === edit.from) {
			const both = insertBoth(before + text, edit.insert, other[0].insert);
			if (both === null) return null;
			other.shift();
			text += both;
			last = null;
			continue;
		}
		text += edit.insert;
		last = { edit, isOwn };
	}
	return text + base.slice(cursor, range.to);
}

export function mergeBranch(
	base: string,
	current: string,
	branch: string,
	maxEditLength = MAX_EDIT_LENGTH,
	keepsAdditions = false,
): BranchMerge {
	if (current === base || current === branch) {
		return { markdown: branch, conflicts: [], kept: [] };
	}
	const ours = withSlide(base, textEdits(base, current, maxEditLength));
	const theirs = withSlide(base, textEdits(base, branch, maxEditLength));
	const conflicts: MergeConflict[] = [];
	const kept: KeptText[] = [];
	let markdown = "";
	let currentOffset = 0;
	let cursor = 0;
	let nextOurs = 0;
	let nextTheirs = 0;
	const keep = (text: string, ownerEdit: boolean) => {
		if (text !== "") {
			kept.push({
				current: currentOffset,
				merged: markdown.length,
				length: text.length,
				ownerEdit,
			});
		}
		markdown += text;
		currentOffset += text.length;
	};
	for (const range of changedRanges(ours, theirs)) {
		keep(base.slice(cursor, range.from), false);
		cursor = range.to;

		const firstOurs = nextOurs;
		while ((ours[nextOurs]?.from ?? Infinity) <= range.to) nextOurs++;
		const firstTheirs = nextTheirs;
		while ((theirs[nextTheirs]?.from ?? Infinity) <= range.to) nextTheirs++;

		const ownEdits = ours.slice(firstOurs, nextOurs);
		const otherEdits = theirs.slice(firstTheirs, nextTheirs);
		const own = render(base, range, ownEdits);
		const other = render(base, range, otherEdits);
		const text = nextTheirs > firstTheirs ? other : own;
		if (text === own) {
			keep(own, true);
			continue;
		}
		const both =
			keepsAdditions && nextOurs > firstOurs
				? keepAdditions(markdown, base, range, ownEdits, otherEdits)
				: null;
		if (both !== null) {
			markdown += both;
			currentOffset += own.length;
			continue;
		}
		if (nextOurs > firstOurs) {
			conflicts.push({
				current: { from: currentOffset, to: currentOffset + own.length },
				merged: { from: markdown.length, to: markdown.length + text.length },
			});
		}
		markdown += text;
		currentOffset += own.length;
	}
	keep(base.slice(cursor), false);
	return { markdown, conflicts: markdown === current ? [] : conflicts, kept };
}

/** Where `offset` in `before` falls in `after`, beside the same words. */
export function carryOffset(
	before: string,
	after: string,
	offset: number,
): number {
	let shift = 0;
	for (const { from, to, insert } of textEdits(before, after)) {
		if (from >= offset) break;
		if (to > offset)
			return from + shift + Math.min(offset - from, insert.length);
		shift += insert.length - (to - from);
	}
	return offset + shift;
}

type PreviewRuns = { runs: DiffRun[]; wholeDraft: boolean };

export function previewRuns(
	current: string,
	merged: string,
	granularity: DiffGranularity,
): PreviewRuns | null {
	const options = { maxEditLength: MAX_PREVIEW_EDIT_LENGTH };
	const changes =
		granularity === "word"
			? diffWordsWithSpace(current, merged, options)
			: diffLines(current, merged, options);
	if (changes) {
		const runs = changes.map(
			({ added, removed, value }): DiffRun => ({
				type: added ? "add" : removed ? "del" : "same",
				text: value,
			}),
		);
		return { runs, wholeDraft: false };
	}
	if (granularity === "word") return null;
	return {
		runs: [
			{ type: "del", text: current },
			{ type: "add", text: merged },
		],
		wholeDraft: true,
	};
}

export function reviewHunks(
	current: string,
	merge: BranchMerge,
	granularity: DiffGranularity,
): { runs: DiffRun[]; conflicts: number[] } | null {
	const preview = previewRuns(current, merge.markdown, granularity);
	if (!preview) return null;
	const { runs, wholeDraft } = preview;
	return { runs, conflicts: wholeDraft ? [0] : conflictHunks(runs, merge) };
}

type Position = { current: number; merged: number };

export function conflictHunks(runs: DiffRun[], merge: BranchMerge): number[] {
	const { conflicts, kept } = merge;
	const marked: number[] = [];
	const at: Position = { current: 0, merged: 0 };
	let start: Position = { ...at };
	let hunk = -1;
	let open = false;
	let gapHunks: number[] = [];
	let dropsOwnerEdit = false;
	let nextKept = 0;
	let nextConflict = 0;

	const closeGap = (end: Position) => {
		let conflicted = false;
		for (; nextConflict < conflicts.length; nextConflict++) {
			const conflict = conflicts[nextConflict];
			if (
				!conflict ||
				conflict.current.to > end.current ||
				conflict.merged.to > end.merged
			) {
				break;
			}
			if (
				conflict.current.from >= start.current &&
				conflict.merged.from >= start.merged
			) {
				conflicted = true;
			}
		}
		if (conflicted || (dropsOwnerEdit && gapHunks.length > 1)) {
			marked.push(...gapHunks);
		}
		gapHunks = [];
		dropsOwnerEdit = false;
	};

	for (const { type, text } of runs) {
		const from: Position = { ...at };
		if (type !== "add") at.current += text.length;
		if (type !== "del") at.merged += text.length;
		if (type === "same") open = false;
		else if (!open) {
			open = true;
			hunk++;
			gapHunks.push(hunk);
		}
		if (type === "add") continue;
		while (nextKept < kept.length) {
			const span = kept[nextKept];
			if (!span || span.current + span.length > from.current) break;
			nextKept++;
		}
		let first = -1;
		let last = -1;
		let movesOwnerEdit = false;
		for (let i = nextKept; i < kept.length; i++) {
			const span = kept[i];
			if (!span || span.current >= at.current) break;
			if (type === "del") {
				if (span.ownerEdit) dropsOwnerEdit = true;
			} else if (span.merged - span.current === from.merged - from.current) {
				if (first < 0) first = Math.max(from.current, span.current);
				last = Math.min(at.current, span.current + span.length);
				movesOwnerEdit = false;
			} else if (span.ownerEdit) {
				if (first < 0) dropsOwnerEdit = true;
				else movesOwnerEdit = true;
			}
		}
		if (first < 0) continue;
		const shift = from.merged - from.current;
		closeGap({ current: first, merged: first + shift });
		dropsOwnerEdit = movesOwnerEdit;
		start = { current: last, merged: last + shift };
	}
	closeGap(at);
	return marked;
}
