import { diffLines, diffWordsWithSpace } from "diff";
import type { DiffGranularity, DiffRun } from "../history/diff";
import type { TextPatch } from "../history/patch";

export type Range = { from: number; to: number };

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
const TRIM_THRESHOLD = 4096;
const LINE_SPLIT_THRESHOLD = 32_768;

function commonPrefixLength(a: string, b: string): number {
	const limit = Math.min(a.length, b.length);
	let i = 0;
	while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i++;
	return i;
}

function commonSuffixLength(a: string, b: string, limit: number): number {
	let i = 0;
	while (
		i < limit &&
		a.charCodeAt(a.length - 1 - i) === b.charCodeAt(b.length - 1 - i)
	) {
		i++;
	}
	return i;
}

function trimCommonLines(
	before: string,
	after: string,
): { prefix: number; beforeEnd: number; afterEnd: number } {
	if (before.length < TRIM_THRESHOLD && after.length < TRIM_THRESHOLD) {
		return { prefix: 0, beforeEnd: before.length, afterEnd: after.length };
	}
	let prefix = commonPrefixLength(before, after);
	while (prefix > 0) {
		if (
			before.charCodeAt(prefix - 1) === 10 &&
			prefix < before.length &&
			prefix < after.length &&
			before.charCodeAt(prefix) > 32 &&
			after.charCodeAt(prefix) > 32
		) {
			break;
		}
		prefix--;
	}
	const remaining = Math.min(before.length, after.length) - prefix;
	const rawSuffix = commonSuffixLength(before, after, remaining);
	let beforeEnd = before.length - rawSuffix;
	let afterEnd = after.length - rawSuffix;
	while (beforeEnd < before.length && afterEnd < after.length) {
		if (
			beforeEnd > prefix &&
			afterEnd > prefix &&
			before.charCodeAt(beforeEnd - 1) === 10 &&
			before.charCodeAt(beforeEnd) > 32
		) {
			break;
		}
		beforeEnd++;
		afterEnd++;
	}
	return { prefix, beforeEnd, afterEnd };
}

function appendChanges(
	edits: TextPatch[],
	changes: readonly { added?: boolean; removed?: boolean; value: string }[],
	startOffset: number,
): void {
	let offset = startOffset;
	let open: TextPatch | null = null;
	for (const change of changes) {
		if (!change.added && !change.removed) {
			offset += change.value.length;
			open = null;
			continue;
		}
		if (!open) {
			const prev = edits.at(-1);
			if (prev && prev.to === offset) {
				open = prev;
			} else {
				open = { from: offset, to: offset, insert: "" };
				edits.push(open);
			}
		}
		if (change.added) {
			open.insert += change.value;
		} else {
			offset += change.value.length;
			open.to = offset;
		}
	}
}

function splitKeepNewlines(text: string): string[] {
	const lines: string[] = [];
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) {
			lines.push(text.slice(start, i + 1));
			start = i + 1;
		}
	}
	if (start < text.length) lines.push(text.slice(start));
	return lines;
}

function pushEdit(
	edits: TextPatch[],
	from: number,
	to: number,
	insert: string,
): void {
	const prev = edits.at(-1);
	if (prev && prev.to === from) {
		prev.to = to;
		prev.insert += insert;
	} else {
		edits.push({ from, to, insert });
	}
}

function isNonSpace(text: string, index: number): boolean {
	return index >= 0 && index < text.length && text.charCodeAt(index) > 32;
}

function diffSingleLine(
	edits: TextPatch[],
	a: string,
	b: string,
	lineOffset: number,
	maxEditLength: number,
): void {
	const limit = Math.min(a.length, b.length);
	let prefix = commonPrefixLength(a, b);
	while (
		prefix > 0 &&
		isNonSpace(a, prefix - 1) &&
		(isNonSpace(a, prefix) || isNonSpace(b, prefix))
	) {
		prefix--;
	}
	const rawSuffix = commonSuffixLength(a, b, limit - prefix);
	let endA = a.length - rawSuffix;
	let endB = b.length - rawSuffix;
	while (
		endA < a.length &&
		endB < b.length &&
		(isNonSpace(a, endA - 1) || isNonSpace(b, endB - 1)) &&
		(isNonSpace(a, endA) || isNonSpace(b, endB))
	) {
		endA++;
		endB++;
	}
	const aMid = a.slice(prefix, endA);
	const bMid = b.slice(prefix, endB);
	const changes = diffWordsWithSpace(aMid, bMid, { maxEditLength });
	if (changes) {
		appendChanges(edits, changes, lineOffset + prefix);
	} else {
		pushEdit(edits, lineOffset + prefix, lineOffset + endA, bMid);
	}
}

function isBlankLine(line: string): boolean {
	return line.trim().length === 0;
}

function alignedLineEdits(
	beforeSlice: string,
	afterSlice: string,
	startOffset: number,
	maxEditLength: number,
): TextPatch[] | null {
	const a = splitKeepNewlines(beforeSlice);
	const b = splitKeepNewlines(afterSlice);
	const edits: TextPatch[] = [];
	let ia = 0;
	let ib = 0;
	let offset = startOffset;
	let consecutiveMismatches = 0;
	let totalMismatches = 0;
	const LOOKAHEAD = 16;
	const MAX_CONSECUTIVE_MISMATCHES = 8;
	const maxTotalMismatches = Math.max(
		16,
		Math.floor(Math.min(a.length, b.length) * 0.35),
	);

	const nextNonBlankMatches = (ai: number, bi: number): boolean => {
		let i = ai;
		let j = bi;
		while (i < a.length && j < b.length) {
			const x = a[i] as string;
			const y = b[j] as string;
			if (x !== y) return false;
			if (!isBlankLine(x)) return true;
			i++;
			j++;
		}
		return i >= a.length && j >= b.length;
	};

	while (ia < a.length && ib < b.length) {
		const la = a[ia] as string;
		const lb = b[ib] as string;
		if (la === lb) {
			offset += la.length;
			ia++;
			ib++;
			if (!isBlankLine(la)) consecutiveMismatches = 0;
			continue;
		}
		let matched = false;
		const laNonBlank = !isBlankLine(la);
		const lbNonBlank = !isBlankLine(lb);
		for (let k = 1; k <= LOOKAHEAD; k++) {
			if (
				laNonBlank &&
				ib + k < b.length &&
				la === b[ib + k] &&
				nextNonBlankMatches(ia + 1, ib + k + 1)
			) {
				let insert = "";
				for (let j = 0; j < k; j++) insert += b[ib + j] as string;
				pushEdit(edits, offset, offset, insert);
				ib += k;
				consecutiveMismatches = 0;
				matched = true;
				break;
			}
			if (
				lbNonBlank &&
				ia + k < a.length &&
				a[ia + k] === lb &&
				nextNonBlankMatches(ia + k + 1, ib + 1)
			) {
				let removed = 0;
				for (let j = 0; j < k; j++) removed += (a[ia + j] as string).length;
				pushEdit(edits, offset, offset + removed, "");
				offset += removed;
				ia += k;
				consecutiveMismatches = 0;
				matched = true;
				break;
			}
		}
		if (matched) continue;
		const remainingMatch = a.length - ia === b.length - ib;
		const nextMatches =
			ia + 1 < a.length &&
			ib + 1 < b.length &&
			nextNonBlankMatches(ia + 1, ib + 1);
		if (!remainingMatch && !nextMatches) return null;
		if (laNonBlank || lbNonBlank) {
			totalMismatches++;
			if (totalMismatches > maxTotalMismatches) return null;
			if (nextMatches) {
				consecutiveMismatches = 0;
			} else {
				consecutiveMismatches++;
				if (consecutiveMismatches > MAX_CONSECUTIVE_MISMATCHES) return null;
			}
		}
		diffSingleLine(edits, la, lb, offset, maxEditLength);
		offset += la.length;
		ia++;
		ib++;
	}

	if (ia < a.length) {
		let removed = 0;
		for (; ia < a.length; ia++) removed += (a[ia] as string).length;
		pushEdit(edits, offset, offset + removed, "");
	}
	if (ib < b.length) {
		let insert = "";
		for (; ib < b.length; ib++) insert += b[ib] as string;
		pushEdit(edits, offset, offset, insert);
	}
	return edits;
}

export function textEdits(
	before: string,
	after: string,
	maxEditLength = MAX_EDIT_LENGTH,
): TextPatch[] {
	if (before === after) return [];
	const { prefix, beforeEnd, afterEnd } = trimCommonLines(before, after);
	const beforeSlice =
		prefix === 0 && beforeEnd === before.length
			? before
			: before.slice(prefix, beforeEnd);
	const afterSlice =
		prefix === 0 && afterEnd === after.length
			? after
			: after.slice(prefix, afterEnd);
	const options = { maxEditLength };

	if (beforeSlice.length + afterSlice.length >= LINE_SPLIT_THRESHOLD) {
		const aligned = alignedLineEdits(
			beforeSlice,
			afterSlice,
			prefix,
			maxEditLength,
		);
		if (aligned) return aligned;
		const lineChanges = diffLines(beforeSlice, afterSlice, options);
		if (!lineChanges) {
			return [{ from: prefix, to: beforeEnd, insert: afterSlice }];
		}
		const edits: TextPatch[] = [];
		let offset = prefix;
		let pendingRemoved = "";
		let pendingAdded = "";
		let blockStart = offset;
		const flushBlock = () => {
			if (!pendingRemoved && !pendingAdded) return;
			if (!pendingRemoved || !pendingAdded) {
				pushEdit(
					edits,
					blockStart,
					blockStart + pendingRemoved.length,
					pendingAdded,
				);
			} else {
				const wordChanges = diffWordsWithSpace(
					pendingRemoved,
					pendingAdded,
					options,
				);
				if (wordChanges) {
					appendChanges(edits, wordChanges, blockStart);
				} else {
					pushEdit(
						edits,
						blockStart,
						blockStart + pendingRemoved.length,
						pendingAdded,
					);
				}
			}
			pendingRemoved = "";
			pendingAdded = "";
		};
		for (const change of lineChanges) {
			if (!change.added && !change.removed) {
				flushBlock();
				offset += change.value.length;
				blockStart = offset;
				continue;
			}
			if (!pendingRemoved && !pendingAdded) blockStart = offset;
			if (change.removed) {
				pendingRemoved += change.value;
				offset += change.value.length;
			} else if (change.added) {
				pendingAdded += change.value;
			}
		}
		flushBlock();
		return edits;
	}

	const changes =
		diffWordsWithSpace(beforeSlice, afterSlice, options) ??
		diffLines(beforeSlice, afterSlice, options);
	if (!changes) {
		return [{ from: prefix, to: beforeEnd, insert: afterSlice }];
	}
	const edits: TextPatch[] = [];
	appendChanges(edits, changes, prefix);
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

export function render(base: string, range: Range, edits: TextPatch[]): string {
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
	maxEditLength = MAX_EDIT_LENGTH,
	keepBoth?: (place: Range, own: string, other: string) => string | null,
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

		const own = render(base, range, ours.slice(firstOurs, nextOurs));
		const other = render(base, range, theirs.slice(firstTheirs, nextTheirs));
		const text = nextTheirs > firstTheirs ? other : own;
		if (text === own) {
			keep(own, true);
			continue;
		}
		const both =
			nextOurs > firstOurs ? (keepBoth?.(range, own, other) ?? null) : null;
		if (nextOurs > firstOurs && both === null) {
			conflicts.push({
				current: { from: currentOffset, to: currentOffset + own.length },
				merged: { from: markdown.length, to: markdown.length + text.length },
			});
		}
		markdown += both ?? text;
		currentOffset += own.length;
	}
	keep(base.slice(cursor), false);
	return { markdown, conflicts: markdown === current ? [] : conflicts, kept };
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
