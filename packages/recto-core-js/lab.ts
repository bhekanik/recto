import { flagPlaceIn } from "@/lib/markdown/flag-place";
import { findFlags, flagInsertion, removeFlag } from "@/lib/markdown/flags";
import { followReview, type LabReview } from "@/lib/writing/lab";
import {
	currentStop,
	decideStop,
	flagOfStop,
	forgetFlag,
	lastFinding,
	metaphorMarks,
	metaphorStops,
	NEW_WALK,
	phrases,
	rememberFlag,
	rememberFlags,
	reworkNote,
	startWalk,
	stepBack,
	wornAlone,
} from "@/lib/writing/metaphors";

type Action = "follow" | "start" | "back" | "keep" | "rework";

function update(review: LabReview, action: Action): LabReview {
	if (action === "follow") return review;
	if (action === "back") return stepBack(review);
	const { text } = review;
	const flags = findFlags(text);
	if (action === "start") return rememberFlags(startWalk(review), flags);
	const stop = currentStop(review);
	if (!stop) throw new Error("That metaphor is gone.");
	const flag = flags[flagOfStop(review, stop, flags)];
	if (action === "keep") {
		const next = flag ? followReview(review, removeFlag(text, flag)) : review;
		return decideStop(forgetFlag(next, stop), action, stop.group);
	}
	if (action !== "rework") throw new Error("Unknown metaphor action.");
	if (flag) return decideStop(rememberFlag(review, stop, flag), action);
	const last = lastFinding(stop);
	const note = reworkNote(review, stop);
	const at = last && flagPlaceIn(text, text, last, note);
	if (at == null) throw new Error("This passage could not be flagged.");
	const insert = flagInsertion(text, at, note);
	const next = followReview(
		review,
		text.slice(0, at) + insert + text.slice(at),
	);
	return decideStop(
		rememberFlag(next, stop, { from: at, to: at + insert.length }),
		action,
		stop.group,
	);
}

export function labReview(
	raw: string,
	markdown: string,
	action: Action,
): string {
	const source: LabReview = JSON.parse(raw);
	const review = followReview(source, markdown);
	if (review.pass !== "metaphors") return JSON.stringify(review);
	if (action !== "follow" && source.walk?.at !== review.walk?.at)
		throw new Error("That metaphor is gone.");
	const next = update({ ...review, walk: review.walk ?? NEW_WALK }, action);
	const stops = metaphorStops(next);
	const current = currentStop(next);
	const choices = stops.map(({ group }) => next.walk?.decided[group]);
	return JSON.stringify({
		...next,
		summary: {
			count: stops.length,
			worn: wornAlone(next),
			kept: choices.filter((choice) => choice === "keep").length,
			flagged: choices.filter((choice) => choice === "rework").length,
			index: stops.findIndex((stop) => stop.group === current?.group),
			phrases: current ? phrases(next, current) : [],
			marks: metaphorMarks(next, ({ from, to }, kind) => ({
				from,
				to,
				kind,
				text: "",
			})),
		},
	});
}
