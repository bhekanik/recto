import { describe, expect, it } from "vitest";

import {
	COLLAPSE_AFTER,
	CONNECTOR_Y,
	layoutMargin,
	NOTE_GAP,
} from "./margin-layout";

describe("margin layout", () => {
	it("places overview notes beside their lines without overlapping", () => {
		const placed = layoutMargin(
			[
				{ id: 0, anchor: 100, height: 70, compactHeight: 28 },
				{ id: 1, anchor: 120, height: 70, compactHeight: 28 },
				{ id: 2, anchor: 340, height: 70, compactHeight: 28 },
			],
			{ openId: null, minTop: 20, maxBottom: 800 },
		);
		const first = placed[0];
		const second = placed[1];
		const third = placed[2];
		if (!first || !second || !third) throw new Error("expected 3 placements");

		expect(first.top).toBe(100 - CONNECTOR_Y);
		expect(first.elbow).toBe(0);
		expect(second.top).toBe(first.top + 70 + NOTE_GAP);
		expect(second.elbow).toBeGreaterThan(0);
		expect(third.top).toBe(340 - CONNECTOR_Y);
		expect(third.elbow).toBe(0);
	});

	it("keeps the first overview note below the summary header floor", () => {
		const placed = layoutMargin(
			[{ id: 0, anchor: 40, height: 70, compactHeight: 28 }],
			{ openId: null, minTop: 150, maxBottom: 800 },
		);

		expect(placed[0]?.top).toBe(150);
		expect(placed[0]?.elbow).toBe(150 + CONNECTOR_Y - 40);
	});

	it("clamps the open card inside the pane and pushes neighbors clear", () => {
		const placed = layoutMargin(
			[
				{ id: 0, anchor: 200, height: 70, compactHeight: 28 },
				{ id: 1, anchor: 540, height: 260, compactHeight: 28 },
				{ id: 2, anchor: 560, height: 70, compactHeight: 28 },
			],
			{ openId: 1, minTop: 16, maxBottom: 600 },
		);

		const open = placed.find((item) => item.id === 1);
		const before = placed.find((item) => item.id === 0);
		const after = placed.find((item) => item.id === 2);
		if (!open || !before || !after) throw new Error("expected all placements");

		expect(open.top).toBe(600 - 260);
		expect(open.condensed).toBe(false);
		expect(before.top + 70 + NOTE_GAP).toBeLessThanOrEqual(open.top);
		expect(after.top).toBeGreaterThanOrEqual(open.top + 260 + NOTE_GAP);
	});

	it("condenses displaced collapsed notes once pushed past the threshold", () => {
		const notes = Array.from({ length: 6 }, (_, id) => ({
			id,
			anchor: 100 + id * 4,
			height: 90,
			compactHeight: 28,
		}));
		const placed = layoutMargin(notes, {
			openId: null,
			minTop: 16,
			maxBottom: 900,
		});

		const displaced = placed.filter(
			(item) => item.top - (item.anchor - CONNECTOR_Y) > COLLAPSE_AFTER,
		);
		expect(displaced.length).toBeGreaterThan(0);
		expect(displaced.every((item) => item.condensed)).toBe(true);
	});
});
