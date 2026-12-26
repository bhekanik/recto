import { describe, expect, it } from "vitest";
import {
	coverHistory,
	type HistoryRange,
	OPENING_RANGES,
	rangeKey,
} from "./history-ranges";

const PAGE = 4;

function readRange(stored: number[], { after, through }: HistoryRange) {
	const matching = stored
		.filter((at) => at > after && (through === null || at <= through))
		.sort((a, b) => a - b);
	const nodes = matching.slice(0, PAGE);
	return {
		nodes,
		next: matching.length > PAGE ? (nodes.at(-1) ?? null) : null,
	};
}

function load(stored: number[], from: HistoryRange[], newest: number) {
	let ranges = from;
	for (let round = 0; round < 50; round += 1) {
		const covered = coverHistory(ranges, (r) => readRange(stored, r), newest);
		if (covered.nodes) return { ranges, nodes: new Set(covered.nodes) };
		ranges = covered.ranges;
	}
	throw new Error("never completed");
}

const stored = Array.from({ length: 23 }, (_, index) => (index + 1) * 10);

describe("coverHistory", () => {
	it("reports no nodes until every range has loaded", () => {
		const first = coverHistory(
			OPENING_RANGES,
			(r) => readRange(stored, r),
			230,
		);
		expect(first.nodes).toBeNull();
		const second = coverHistory(
			first.ranges,
			(r) => (r.after === 230 ? undefined : readRange(stored, r)),
			230,
		);
		expect(second.nodes).toBeNull();
		expect(load(stored, OPENING_RANGES, 230).nodes).toEqual(new Set(stored));
	});

	it("keeps every node when a late commit lands inside a full range", () => {
		const opened = load(stored, OPENING_RANGES, 230);
		const later = [...stored, 15, 16];
		const after = load(later, opened.ranges, 0);
		expect(after.nodes).toEqual(new Set(later));
	});

	it("adds a new open range as saves fill the last one", () => {
		const opened = load(stored, OPENING_RANGES, 230);
		const later = [...stored, 240, 250, 260, 270, 280];
		const after = load(later, opened.ranges, 0);
		expect(after.nodes).toEqual(new Set(later));
		expect(after.ranges.map(rangeKey)).toEqual([
			...opened.ranges.map(rangeKey),
			"270:open",
		]);
	});
});
