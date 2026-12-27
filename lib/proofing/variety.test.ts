import { describe, expect, it } from "vitest";

import {
	aiLanguageInstruction,
	normalizeLangTag,
	parseDocumentLanguage,
	resolveDocumentLanguage,
	resolveVariety,
	varietyFor,
} from "./variety";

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

	it("parses piece language tags and variety names", () => {
		expect(parseDocumentLanguage("")).toBeNull();
		expect(parseDocumentLanguage("en-GB")).toBe("british");
		expect(parseDocumentLanguage("en_GB")).toBe("british");
		expect(parseDocumentLanguage("british")).toBe("british");
		expect(parseDocumentLanguage("en-US")).toBe("american");
		expect(parseDocumentLanguage("en-AU")).toBe("australian");
		expect(parseDocumentLanguage("en-CA")).toBe("canadian");
		expect(parseDocumentLanguage("en-IN")).toBe("indian");
		expect(parseDocumentLanguage("fr")).toBe("other");
	});

	it("lets a piece language override the default language", () => {
		expect(resolveDocumentLanguage("en-GB", "american")).toEqual({
			variety: "british",
			isOtherLanguage: false,
			langTag: "en-GB",
			override: "british",
		});
		expect(resolveDocumentLanguage("", "british")).toEqual({
			variety: "british",
			isOtherLanguage: false,
			langTag: "en-GB",
			override: null,
		});
		expect(resolveDocumentLanguage("fr-FR", "american")).toEqual({
			variety: "american",
			isOtherLanguage: true,
			langTag: "fr-FR",
			override: "other",
		});
	});

	it("normalizes safe BCP-47 tags and builds AI language instructions", () => {
		expect(normalizeLangTag("british")).toBe("en-GB");
		expect(normalizeLangTag("fr_FR")).toBe("fr-FR");
		expect(normalizeLangTag("not valid! <script>")).toBe("en");
		expect(aiLanguageInstruction("")).toBeNull();
		expect(aiLanguageInstruction("en-GB")).toContain("British English");
		expect(aiLanguageInstruction("fr")).toContain('"fr"');
	});
});
