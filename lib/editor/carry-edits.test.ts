import { describe, expect, it } from "vitest";

import { carryOffset } from "./carry-edits";

describe("carryOffset", () => {
	it.each([
		["after an earlier insertion", "one two", "zero one two", 3, 8],
		["before text added right there", "one two", "one two three", 7, 7],
		["after an earlier deletion", "one two three", "one three", 13, 9],
	])("stays beside the same words %s", (_name, before, after, at, expected) => {
		expect(carryOffset(before, after, at)).toBe(expected);
	});
});
