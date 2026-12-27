import { expect, it, vi } from "vitest";

import { isShownFormOf } from "./normalize";
import { stringifyMdast } from "./serialize";

vi.mock("./serialize", async (importOriginal) => {
	const original = await importOriginal<typeof import("./serialize")>();
	return { ...original, stringifyMdast: vi.fn(original.stringifyMdast) };
});

it("reads the same saved draft once, however often it is compared", () => {
	const saved = "A *first* line.\n";
	expect(isShownFormOf("A _first_ line.\n", saved)).toBe(true);
	expect(isShownFormOf("A _first_ line.\n", saved)).toBe(true);
	expect(isShownFormOf("A _second_ line.\n", saved)).toBe(false);
	expect(stringifyMdast).toHaveBeenCalledOnce();
	expect(isShownFormOf("A _second_ line.\n", "A *second* line.\n")).toBe(true);
	expect(stringifyMdast).toHaveBeenCalledTimes(2);
});
