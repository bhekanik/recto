import { describe, expect, it } from "vitest";

import { resolveVariety, varietyFor } from "./variety";

describe("English variety", () => {
	it.each([
		["en-US", "american"],
		["en-GB", "british"],
		["en-ZA", "british"],
		["en-AU", "australian"],
		["en-Latn-CA", "canadian"],
		["en", "american"],
		["fr-FR", "american"],
	])("reads %s as %s", (locale, variety) => {
		expect(varietyFor(locale)).toBe(variety);
	});

	it("keeps the writer's own choice", () => {
		expect(resolveVariety("indian")).toBe("indian");
	});
});
