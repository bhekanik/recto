import { describe, expect, it } from "vitest";

import { findFlags, flagToken } from "@/lib/markdown/flags";
import { followReview, type LabReview, labMarksFor } from "./lab";
import {
	closeStop,
	currentStop,
	decideStop,
	flagOfStop,
	metaphorStops,
	NEW_WALK,
	phrases,
	rememberFlag,
	reworkNote,
	selectStop,
	startWalk,
	stepBack,
	stepNext,
	wornAlone,
} from "./metaphors";

const text =
	"I grasp the idea. The attack was nestled amid war. See what the toolkits buy you when you point them at it.";

function finding(phrase: string, group: number, worn: boolean) {
	const from = text.indexOf(phrase);
	return { from, to: from + phrase.length, reason: "", group, worn };
}

const review: LabReview = {
	pass: "metaphors",
	assessment: "",
	findings: [
		finding("grasp", 0, true),
		finding("nestled", 1, false),
		finding("toolkits", 2, true),
		finding("buy", 2, true),
		finding("point", 2, true),
	],
	opening: null,
	openings: [],
	dropped: 0,
	text,
	walk: NEW_WALK,
};

const kinds = (shown: LabReview) =>
	labMarksFor(null, shown).map((mark) => [mark.kind, mark.text]);

describe("the metaphor walkthrough", () => {
	it("stops at fresh metaphors and at worn-out ones that meet, never at a worn-out one alone", () => {
		expect(metaphorStops(review).map((stop) => phrases(review, stop))).toEqual([
			["nestled"],
			["toolkits", "buy", "point"],
		]);
		expect(wornAlone(review)).toBe(1);
	});

	it("records each choice, goes back, and resumes at the first undecided stop", () => {
		const first = startWalk(review);
		expect(first.walk?.at).toBe(1);
		const second = decideStop(first, "keep");
		expect(second.walk).toEqual({ at: 2, decided: { 1: "keep" } });
		expect(stepBack(second).walk?.at).toBe(1);
		expect(stepBack(first)).toBe(first);
		expect(startWalk(second).walk?.at).toBe(2);
		const done = decideStop(second, "rework");
		expect(done.walk).toEqual({
			at: null,
			decided: { 1: "keep", 2: "rework" },
		});
		expect(startWalk(done).walk?.at).toBe(1);
	});

	it("keeps the current sentence apart from the rest and quiets what is decided", () => {
		expect(kinds(review)).toEqual([
			["lab-metaphor-quiet", "grasp"],
			["lab-metaphor", "nestled"],
			["lab-metaphor", "toolkits"],
			["lab-metaphor", "buy"],
			["lab-metaphor", "point"],
		]);
		expect(kinds(decideStop(startWalk(review), "keep"))).toEqual([
			["lab-metaphor-quiet", "grasp"],
			["lab-metaphor-quiet", "nestled"],
			[
				"lab-passage",
				"See what the toolkits buy you when you point them at it.",
			],
			["lab-metaphor-current", "toolkits"],
			["lab-metaphor-current", "buy"],
			["lab-metaphor-current", "point"],
		]);
	});

	it("moves on when the writer deletes the metaphor being judged", () => {
		const walking = startWalk(review);
		const edited = text.replace("The attack was nestled amid war. ", "");
		const followed = followReview(walking, edited);
		expect(currentStop(followed)?.group).toBe(2);
	});

	it("selects a stop directly, steps forward, closes back to overview, and tags only stop marks with a group", () => {
		const jumped = selectStop(review, 2);
		expect(jumped.walk?.at).toBe(2);
		expect(selectStop(review, 0).walk?.at).toBeNull();
		expect(stepNext(startWalk(review)).walk?.at).toBe(2);
		expect(closeStop(jumped).walk?.at).toBeNull();

		const marks = labMarksFor(null, review);
		expect(marks.find((mark) => mark.text === "grasp")?.group).toBeUndefined();
		expect(marks.find((mark) => mark.text === "nestled")?.group).toBe(1);
		expect(marks.find((mark) => mark.text === "toolkits")?.group).toBe(2);
	});

	it.each([
		["**overarching** pillars", "overarching pillars"],
		["the city _actually_ kept", "the city actually kept"],
		["the snake_case trap", "the snake_case trap"],
		["the pillar&rsquo;s shadow", "the pillar’s shadow"],
		["a [pillar](https://a.b/c_(d)) here", "a pillar here"],
		["a pillar](https://a.b) here", "a pillar here"],
		["a pillar \\| stone", "a pillar | stone"],
		["a pillar<!--flag: rework--> here", "a pillar here"],
	])("quotes %j without its formatting", (text, plain) => {
		const shown: LabReview = {
			...review,
			text,
			findings: [
				{ from: 0, to: text.length, reason: "", group: 0, worn: false },
			],
		};
		const stop = metaphorStops(shown)[0];
		expect(stop && phrases(shown, stop)).toEqual([plain]);
	});

	it("quotes a link by name without its reference", () => {
		const phrase = "a [pillar][ref] and [mast]";
		const shown: LabReview = {
			...review,
			text: `${phrase}.\n\n[ref]: https://a.b\n[mast]: https://a.b`,
			findings: [
				{ from: 0, to: phrase.length, reason: "", group: 0, worn: false },
			],
		};
		const stop = metaphorStops(shown)[0];
		expect(stop && phrases(shown, stop)).toEqual(["a pillar and mast"]);
	});

	it("names the words to rework in the flag", () => {
		const stop = metaphorStops(review)[1];
		expect(stop && reworkNote(review, stop)).toBe(
			"Rework the metaphor: toolkits, buy, point",
		);
	});
});

describe("the flag of a stop", () => {
	const draft =
		"One pillar stands.\n\nAnother pillar falls.\n\nA pillar waits.";
	const alike: LabReview = {
		...review,
		text: draft,
		findings: [...draft.matchAll(/pillar/g)].map(({ index }, group) => ({
			from: index,
			to: index + 6,
			reason: "",
			group,
		})),
	};
	const flagAfter = (shown: LabReview, group: number) => {
		const stop = metaphorStops(shown)[group];
		const at = stop?.findings[0]?.to ?? 0;
		const token = stop ? flagToken(reworkNote(shown, stop)) : "";
		return followReview(
			shown,
			shown.text.slice(0, at) + token + shown.text.slice(at),
		);
	};
	const flags = (shown: LabReview) =>
		metaphorStops(shown).map((stop) =>
			flagOfStop(shown, stop, findFlags(shown.text)),
		);

	it("belongs to one stop when several have the same words", () => {
		expect(flags(alike)).toEqual([-1, -1, -1]);
		expect(flags(flagAfter(alike, 0))).toEqual([0, -1, -1]);
		expect(flags(flagAfter(alike, 1))).toEqual([-1, 0, -1]);
		expect(flags(flagAfter(flagAfter(alike, 0), 1))).toEqual([0, 1, -1]);
		expect(flags(flagAfter(flagAfter(alike, 2), 0))).toEqual([0, -1, 1]);
	});

	it("is found after the last metaphor of a group in two paragraphs", () => {
		const group: LabReview = {
			...alike,
			findings: alike.findings.slice(1).map((one) => ({ ...one, group: 0 })),
		};
		const at = group.findings[1]?.to ?? 0;
		const stop = metaphorStops(group)[0];
		const token = stop ? flagToken(reworkNote(group, stop)) : "";
		const flagged = followReview(
			group,
			draft.slice(0, at) + token + draft.slice(at),
		);
		expect(flags(flagged)).toEqual([0]);
	});

	const remembered = (group: number) => {
		const shown = flagAfter(alike, group);
		const stop = metaphorStops(shown)[group];
		if (!stop) throw new Error("no stop");
		const flags = findFlags(shown.text);
		return rememberFlag(shown, stop, flags[flagOfStop(shown, stop, flags)]);
	};
	const edited = (shown: LabReview, words: string, text: string) =>
		followReview(shown, shown.text.replace(words, text));

	it.each([
		["the phrase", "Another pillar", "Another column", [-1, 0, -1]],
		["the whole metaphor", "Another pillar", "A column", [-1, -1]],
		["the words before it", "Another", "The other", [-1, 0, -1]],
	])("stays with its stop after an edit to %s", (_what, words, text, found) => {
		expect(flags(edited(remembered(1), words, text))).toEqual(found);
	});

	it("is still found when words are typed before it", () => {
		const typed = edited(remembered(1), "<!--", " of hope<!--");
		expect(flags(typed)).toEqual([-1, 0, -1]);
	});

	it("is never another stop's, even when it was not remembered", () => {
		const typed = edited(flagAfter(alike, 1), "Another pillar", "A column");
		expect(flags(typed)).toEqual([-1, -1]);
	});

	it.each([
		"[pillar](https://a.b/Pillar_(architecture))",
		"[pillar][ref]",
		"“pillar.”",
		"**pillar**",
	])("is found again after %j in a later run", (source) => {
		const note = flagToken("Rework the metaphor: pillar");
		const text = `A ${source}${note} waits.\n\n[ref]: https://a.b`;
		const from = text.indexOf("pillar");
		const later: LabReview = {
			...alike,
			text,
			findings: [{ from, to: from + 6, reason: "", group: 0 }],
		};
		expect(flags(later)).toEqual([0]);
	});
});
