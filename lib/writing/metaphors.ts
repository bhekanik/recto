import { computePatch } from "@/lib/history/patch";
import { textBlockAt } from "@/lib/markdown/flag-place";
import { FLAG_GUARD, type Flag, flagToken } from "@/lib/markdown/flags";
import { lettersOf, visibleText } from "@/lib/markdown/visible-text";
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
	return stop.findings.map(({ from, to }) =>
		visibleText(review.text, from, to),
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

export function selectStop(review: LabReview, group: number): LabReview {
	if (!metaphorStops(review).some((stop) => stop.group === group))
		return review;
	return moveTo(review, group);
}

export function stepNext(review: LabReview): LabReview {
	const at = review.walk?.at ?? null;
	if (at === null) return startWalk(review);
	const next = metaphorStops(review).find((stop) => stop.group > at);
	return next ? moveTo(review, next.group) : review;
}

export function closeStop(review: LabReview): LabReview {
	if (!review.walk || review.walk.at === null) return review;
	return moveTo(review, null);
}

export function decideStop(
	review: LabReview,
	choice: MetaphorChoice,
	at = review.walk?.at ?? null,
): LabReview {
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
const EDGE_PUNCTUATION = /^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;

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
	const followed = review.walk?.flags ?? {};
	const ownerOf = ({ from, to }: Flag) =>
		Object.keys(followed).find((group) => {
			const range = followed[Number(group)];
			return range?.from === from && range.to === to;
		});
	const own = flags.findIndex(
		(flag) =>
			ownerOf(flag) === String(stop.group) && flag.note.startsWith(REWORK),
	);
	if (own !== -1) return own;

	const last = lastFinding(stop);
	const letters = lettersOf(reworkNote(review, stop));
	const alike = flags.filter(
		(flag) => lettersOf(flag.note) === letters && !ownerOf(flag),
	);
	if (!last || alike.length === 0) return -1;
	const block = textBlockAt(review.text, last);
	const found = alike.find(
		({ from, to }) => block && block.from <= from && to <= block.to,
	);
	return found ? flags.indexOf(found) : -1;
}

export function onlyNewFlag(
	before: string,
	after: string,
	note: string,
): Range | undefined {
	const { from, insert } = computePatch(before, after);
	const token = flagToken(note);
	const at = insert.indexOf(token);
	if (at === -1 || insert.includes(token, at + 1)) return undefined;
	const start = from + at;
	return {
		from: after[start - 1] === FLAG_GUARD ? start - 1 : start,
		to: start + token.length,
	};
}

export function forgetFlag(review: LabReview, stop: MetaphorStop): LabReview {
	if (!review.walk?.flags) return review;
	const { [stop.group]: _removed, ...flags } = review.walk.flags;
	return { ...review, walk: { ...review.walk, flags } };
}

export function rememberFlag(
	review: LabReview,
	stop: MetaphorStop,
	flag: Range | undefined,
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
	mark: (
		range: Range,
		kind: WritingMark["kind"],
		group?: number,
	) => WritingMark,
): WritingMark[] {
	const current = currentStop(review);
	const passage = current && passageOf(review, current);
	const stops = new Set(metaphorStops(review).map((stop) => stop.group));
	const marks = review.findings.map((finding) => {
		const group = finding.group ?? 0;
		const stopGroup = stops.has(group) ? group : undefined;
		if (group === current?.group)
			return mark(finding, "lab-metaphor-current", stopGroup);
		const quiet = !stops.has(group) || review.walk?.decided[group];
		return mark(
			finding,
			quiet ? "lab-metaphor-quiet" : "lab-metaphor",
			stopGroup,
		);
	});
	return passage ? [mark(passage, "lab-passage"), ...marks] : marks;
}
