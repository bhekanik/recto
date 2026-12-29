import { describe, expect, it } from "vitest";
import { findFlags } from "@/lib/markdown/flags";
import type { LabReview } from "@/lib/writing/lab";
import { labReview } from "./lab";

const text = "The **sun** smiled.\n\nTime flies.\n\nA deadline looms.";
const review: LabReview = {
	pass: "metaphors",
	assessment: "",
	findings: ["sun", "smiled", "Time flies", "looms"].map((word, i) => ({
		from: text.indexOf(word),
		to: text.indexOf(word) + word.length,
		group: [0, 0, 1, 2][i] ?? 0,
		worn: i !== 2,
		reason: "A face in the sky.",
		real: "No.",
		feeling: "Warm.",
		doubt: "Does it fit?",
	})),
	opening: null,
	openings: [],
	dropped: 0,
	text,
};

function move(
	source: LabReview,
	action: Parameters<typeof labReview>[2],
	markdown = source.text,
) {
	return JSON.parse(labReview(JSON.stringify(source), markdown, action));
}

describe("Mac Lab review", () => {
	it.each([
		"proofread",
		"tone",
	] as const)("keeps the %s assessment, reason and suggestion as the passage moves", (pass) => {
		const finding = {
			from: 0,
			to: 3,
			reason: "Check the verb.",
			suggestion: "was",
		};
		const source = {
			...review,
			pass,
			text: "are here",
			assessment: "Read the opening.",
			findings: [finding],
		};
		const next = move(source, "follow", "We are here");
		expect(next.assessment).toBe(source.assessment);
		expect(next.findings).toEqual([{ ...finding, from: 3, to: 6 }]);
		expect(next.walk).toBeUndefined();
	});
	it("groups nearby phrases, keeps a lone worn one quiet and reveals the current passage", () => {
		const start = move(review, "start");
		expect(start.summary).toMatchObject({
			count: 2,
			worn: 1,
			index: 0,
			phrases: ["sun", "smiled"],
		});
		expect(
			start.summary.marks.map((mark: { kind: string }) => mark.kind),
		).toEqual([
			"lab-passage",
			"lab-metaphor-current",
			"lab-metaphor-current",
			"lab-metaphor",
			"lab-metaphor-quiet",
		]);
		expect(start.findings[0]).toEqual(review.findings[0]);
	});
	it("flags once, follows edits, revisits and removes only its own note", () => {
		const base = text.replace("smiled.", "smiled.<!--flag: leave me-->");
		const first = move(move(review, "follow", base), "start");
		const flagged = move(first, "rework");
		expect(findFlags(flagged.text).map((f) => f.note)).toEqual([
			"leave me",
			"Rework the metaphor: sun, smiled",
		]);
		const back = move(flagged, "back", `Before. ${flagged.text}`);
		const again = move(back, "rework");
		expect(again.text).toBe(back.text);
		const kept = move(move(again, "back"), "keep");
		expect(kept.text).toBe(`Before. ${base}`);
		const done = move(kept, "keep");
		expect(done.summary).toMatchObject({ kept: 2, flagged: 0, index: -1 });
		expect(move(done, "start").walk.at).toBe(0);
	});
	it("never applies a decision to the next group after a deletion", () => {
		const start = move(review, "start");
		const changed = text.slice(text.indexOf("Time"));
		expect(() => move(start, "keep", changed)).toThrow("gone");
		expect(move(start, "follow", changed).walk.at).toBe(1);
	});
	it("supports direct stop selection, stepping forward, closing to overview, and exposes stop summaries", () => {
		const overview = move(review, "follow");
		expect(overview.summary.stops).toHaveLength(2);
		expect(overview.summary.stops[0]).toMatchObject({
			group: 0,
			phrases: ["sun", "smiled"],
			reason: "A face in the sky.",
		});
		expect(overview.summary.stops[1]).toMatchObject({
			group: 1,
			phrases: ["Time flies"],
		});
		const jumped = move(overview, "select:1");
		expect(jumped.walk.at).toBe(1);
		const closed = move(jumped, "close");
		expect(closed.walk.at).toBeNull();
		const started = move(closed, "start");
		expect(started.walk.at).toBe(0);
		const advanced = move(started, "next");
		expect(advanced.walk.at).toBe(1);
	});
});
