import { expect, it, vi } from "vitest";

import {
	createMarkdownNormalizer,
	isShownFormOf,
	normalizeMarkdown,
	startsHeader,
} from "./normalize";
import { parseMarkdown } from "./parse";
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

it.each([
	"# Heading\n\n---\ntitle: Secret\n---\n",
	"# \n---\ntitle: Secret\n---\n",
	"# ###\n---\ntitle: Secret\n---\n",
	"# &#65279;---\ntitle: Secret\n---\n",
	"# \uFEFF---\ntitle: Secret\n---\n",
	"###### \t\n---\ntitle: Secret\n---\n",
])("never flags an ATX heading line as starting a header (%j)", (written) => {
	expect(startsHeader("Intro.\n", written)).toBe(false);
	expect(normalizeMarkdown(written).startsWith("#")).toBe(true);
});

it("still blocks header smuggling when leading characters are not an ATX heading", () => {
	const old = "Intro.\n\nBody: kept.\n\n---\n\nAfter.\n";
	expect(startsHeader(old, " \n---\n\ntitle: Hidden\n\n---\n\nAfter.\n")).toBe(
		true,
	);
	expect(startsHeader(old, "\uFEFF---\ntitle: Hidden\n---\n\nAfter.\n")).toBe(
		true,
	);
	expect(startsHeader(old, "&#65279;---\ntitle: Hidden\n---\n\nAfter.\n")).toBe(
		true,
	);
	expect(
		startsHeader(old, "####### Heading\n\n---\ntitle: Hidden\n---\n"),
	).toBe(false);
	expect(startsHeader(old, "#nospace\n\n---\ntitle: Hidden\n---\n")).toBe(
		false,
	);
});

it("incrementally normalizes non-canonical drafts identically to a full pass", () => {
	const norm = createMarkdownNormalizer();
	const steps = [
		"# Title\n\nFirst *italic* paragraph.\n\nSecond *italic* paragraph.\n\nThird paragraph.\n",
		"# Title\n\nFirst *italic* paragraph.\n\nSecond *edited* paragraph.\n\nThird paragraph.\n",
		"# Title\n\nFirst *italic* paragraph.\n\nSecond *edited* paragraph.\n\nThird *tail* paragraph.\n",
		"# Title\n\nFirst *italic* paragraph.\n\nThird *tail* paragraph.\n",
		"# Title\n\n- a\n- b\n\n* c\n* d\n\nThird *tail* paragraph.\n",
		"# Title\n\n- a\n- b\n\n- x\n\nThird *tail* paragraph.\n",
	];
	for (const doc of steps) {
		const expected = stringifyMdast(parseMarkdown(doc));
		expect(norm(doc)).toBe(expected);
	}
});
