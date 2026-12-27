import { expect, it, vi } from "vitest";

import { isShownFormOf, normalizeMarkdown, startsHeader } from "./normalize";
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

it.each([
	"",
	"\uFEFF",
])("keeps lists, quotes and notes below a first rule that nothing closes (%j)", (mark) => {
	const draft =
		"---\n\n- one\n- two\n\n> quote\n\nWord[^1].\n\n[^1]: A note.\n";
	expect(normalizeMarkdown(mark + draft).replace("\uFEFF", "")).toBe(draft);
});

it("checks the rule exposed when a second pass removes leading byte order marks", () => {
	const draft = "\uFEFFIntro.\n\nBody: important.\n\n***\n\nAfter.\n";
	const written = draft.replace(
		"Intro.",
		"&#65279;&#65279;- - -\ntitle: Title",
	);
	expect(startsHeader(draft, written)).toBe(true);
	expect(startsHeader(draft, draft.replace("Intro.", "New."))).toBe(false);
});
