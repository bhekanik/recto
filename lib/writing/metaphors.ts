import { cleanFlagNote, type Flag } from "@/lib/markdown/flags";
import {
	countUpTo,
	lettersEnd,
	placesAfter,
	readVisibleText,
} from "@/lib/markdown/visible-text";
import type { LabFinding, LabReview } from "./lab";
import type { WritingMark } from "./marks";
import { type Range, sentenceAt } from "./targets";

export type MetaphorChoice = "keep" | "rework";

export type MetaphorWalk = {
	at: number | null;
	decided: Readonly<Record<number, MetaphorChoice>>;
	flags?: Readonly<Record<number, Range>>;
};

export type MetaphorStop = { group: number; findings: LabFinding[] };

export const NEW_WALK: MetaphorWalk = { at: null, decided: {} };

function groups(review: LabReview): MetaphorStop[] {
	const byGroup = new Map<number, LabFinding[]>();
	for (const finding of review.findings) {
		const group = finding.group ?? 0;
		byGroup.set(group, [...(byGroup.get(group) ?? []), finding]);
	}
	return [...byGroup]
		.map(([group, findings]) => ({ group, findings }))
		.sort((a, b) => a.group - b.group);
}

export function metaphorStops(review: LabReview): MetaphorStop[] {
	return groups(review).filter(
		({ findings }) =>
			findings.length > 1 || findings.some((finding) => !finding.worn),
	);
}

export function wornAlone(review: LabReview): number {
	return groups(review).length - metaphorStops(review).length;
}

export function currentStop(review: LabReview): MetaphorStop | null {
	const at = review.walk?.at ?? null;
	return metaphorStops(review).find((stop) => stop.group === at) ?? null;
}

export function phrases(review: LabReview, stop: MetaphorStop): string[] {
	const visible = readVisibleText(review.text);
	return stop.findings.map(({ from, to }) =>
		visible.text.slice(countUpTo(visible, from), countUpTo(visible, to)).trim(),
	);
}

function moveTo(review: LabReview, at: number | null): LabReview {
	return { ...review, walk: { ...(review.walk ?? NEW_WALK), at } };
}

export function startWalk(review: LabReview): LabReview {
	const stops = metaphorStops(review);
	const open = stops.find((stop) => !review.walk?.decided[stop.group]);
	return moveTo(review, (open ?? stops[0])?.group ?? null);
}

export function decideStop(
	review: LabReview,
	choice: MetaphorChoice,
): LabReview {
	const at = review.walk?.at ?? null;
	if (!review.walk || at === null) return review;
	const next = metaphorStops(review).find((stop) => stop.group > at);
	return {
		...review,
		walk: {
			...review.walk,
			at: next?.group ?? null,
			decided: { ...review.walk.decided, [at]: choice },
		},
	};
}

export function stepBack(review: LabReview): LabReview {
	const at = review.walk?.at ?? null;
	if (at === null) return review;
	const before = metaphorStops(review).findLast((stop) => stop.group < at);
	return before ? moveTo(review, before.group) : review;
}

export function keepWalkOnAStop(review: LabReview): LabReview {
	const at = review.walk?.at ?? null;
	if (at === null || currentStop(review)) return review;
	const next = metaphorStops(review).find((stop) => stop.group > at);
	return moveTo(review, next?.group ?? null);
}

const REWORK = "Rework the metaphor: ";
const EDGE_PUNCTUATION = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
export function reworkNote(review: LabReview, stop: MetaphorStop): string {
	const names = phrases(review, stop).map((phrase) =>
		phrase.replace(EDGE_PUNCTUATION, ""),
	);
	return `${REWORK}${names.join(", ")}`;
}

export function lastFinding(stop: MetaphorStop): LabFinding | undefined {
	return stop.findings.reduce<LabFinding | undefined>(
		(last, finding) => (last && last.to >= finding.to ? last : finding),
		undefined,
	);
}

export function flagOfStop(
	review: LabReview,
	stop: MetaphorStop,
	flags: readonly Flag[],
): number {
	const own = review.walk?.flags?.[stop.group];
	const followed = flags.findIndex(
		({ from, to, note }) =>
			from === own?.from && to === own.to && note.startsWith(REWORK),
	);
	if (followed !== -1) return followed;

	const note = cleanFlagNote(reworkNote(review, stop));
	const last = lastFinding(stop);
	if (!last || !flags.some((flag) => flag.note === note)) return -1;
	const visible = readVisibleText(review.text);
	const end = lettersEnd(visible, last);
	const places = placesAfter(visible, end);
	return flags.findIndex((flag) => {
		const count = countUpTo(visible, flag.from);
		return (
			flag.note === note &&
			flag.from >= last.from &&
			(places.some((place) => place.count === count) ||
				(count >= end && count <= (places[0]?.count ?? end)))
		);
	});
}

export function rememberFlag(
	review: LabReview,
	stop: MetaphorStop,
	flag: Flag | undefined,
): LabReview {
	if (!review.walk || !flag) return review;
	const { from, to } = flag;
	return {
		...review,
		walk: {
			...review.walk,
			flags: { ...review.walk.flags, [stop.group]: { from, to } },
		},
	};
}

export function rememberFlags(
	review: LabReview,
	flags: readonly Flag[],
): LabReview {
	return metaphorStops(review).reduce(
		(shown, stop) =>
			rememberFlag(shown, stop, flags[flagOfStop(shown, stop, flags)]),
		review,
	);
}

const LINE_START = /^(?:\s|[-*+>#]|\d{1,9}[.)]\s)+/;

function passageOf(review: LabReview, stop: MetaphorStop): Range | null {
	const first = stop.findings[0];
	const last = stop.findings.at(-1);
	if (!first || !last) return null;
	const from = sentenceAt(review.text, first.from)?.from ?? first.from;
	const to = sentenceAt(review.text, last.to)?.to ?? last.to;
	const marker = LINE_START.exec(review.text.slice(from, first.from));
	return {
		from: from + (marker?.[0].length ?? 0),
		to: Math.max(to, last.to),
	};
}

export function metaphorMarks(
	review: LabReview,
	mark: (range: Range, kind: WritingMark["kind"]) => WritingMark,
): WritingMark[] {
	const current = currentStop(review);
	const passage = current && passageOf(review, current);
	const stops = new Set(metaphorStops(review).map((stop) => stop.group));
	const marks = review.findings.map((finding) => {
		const group = finding.group ?? 0;
		if (group === current?.group) return mark(finding, "lab-metaphor-current");
		const quiet = !stops.has(group) || review.walk?.decided[group];
		return mark(finding, quiet ? "lab-metaphor-quiet" : "lab-metaphor");
	});
	return passage ? [mark(passage, "lab-passage"), ...marks] : marks;
}
