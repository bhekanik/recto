import { describe, expect, it } from "vitest";

import { applyPatch, computePatch, encodePatch } from "@/lib/history/patch";
import { applyTransform, type TransformRange } from "./apply-transform";

describe("applyTransform (plan 009 — patch-from-AI path)", () => {
	const doc = "The quick brown fox jumps.";

	it("replaces a mid-document span", () => {
		// "quick brown" → "swift red"
		const range: TransformRange = { from: 4, to: 15 };
		expect(applyTransform(doc, range, "swift red")).toBe(
			"The swift red fox jumps.",
		);
	});

	it("replaces at the start (from=0)", () => {
		expect(applyTransform(doc, { from: 0, to: 3 }, "A")).toBe(
			"A quick brown fox jumps.",
		);
	});

	it("replaces at the end (to=len)", () => {
		const len = doc.length;
		expect(applyTransform(doc, { from: len - 1, to: len }, "!")).toBe(
			"The quick brown fox jumps!",
		);
	});

	it("treats empty aiText as a deletion", () => {
		expect(applyTransform(doc, { from: 3, to: 9 }, "")).toBe(
			"The brown fox jumps.",
		);
	});

	it("matches doc.slice(0,from) + aiText + doc.slice(to) when no mark is cut", () => {
		const from = 4;
		const to = 9;
		const aiText = "REPLACED";
		expect(applyTransform(doc, { from, to }, aiText)).toBe(
			doc.slice(0, from) + aiText + doc.slice(to),
		);
	});

	it.each([
		[
			"starts before bold text and ends inside it",
			"One ⟦two **three⟧ four** five.",
			"One new text **four** five.",
		],
		[
			"starts inside bold text and ends after it",
			"One **two ⟦three** four⟧ five.",
			"One **two** new text five.",
		],
		["takes all of the mark that it cuts", "a ⟦b **c⟧** d", "a new text d"],
		["is inside one mark", "a **b ⟦c⟧ d** e", "a **b new text d** e"],
		[
			"cuts nested marks",
			"a **b _c ⟦d_ e** ~~f⟧ g~~ h",
			"a **b _c_** new text ~~g~~ h",
		],
		[
			"cuts a link",
			"a [b ⟦c](https://x.example/a) d⟧ e",
			"a [b](https://x.example/a) new text e",
		],
		[
			"cuts a link without a label of its own",
			"a [b ⟦c] d⟧ e\n\n[b c]: https://x.example/a\n",
			"a [b][b c] new text e\n\n[b c]: https://x.example/a\n",
		],
		[
			"cuts a bare address",
			"a ⟦b <https://x.⟧example/a> c",
			"a new text[example/a](<https://x.example/a>) c",
		],
		["cuts code", "a ``b` ⟦c`` d⟧ e", "a `` b` `` new text e"],
		[
			"cuts two marks in two blocks",
			"- a **b ⟦c**\n- _d⟧ e_\n",
			"- a **b** new text _e_\n",
		],
	])("keeps the marks outside a range that %s", (_, marked, expected) => {
		const range = { from: marked.indexOf("⟦"), to: marked.indexOf("⟧") - 1 };
		expect(applyTransform(marked.replace(/[⟦⟧]/g, ""), range, "new text")).toBe(
			expected,
		);
	});

	it.each([
		[
			"closes a mark",
			"One **two ⟦three⟧ four**.",
			"a\n\nb",
			"One **two** a\n\nb **four**.",
		],
		[
			"writes an open fence as text",
			"⟦One⟧\n\nTwo.",
			"```",
			"&#x60;``\n\nTwo.",
		],
	])("%s that would change the text around it", (_, marked, text, expected) => {
		const range = { from: marked.indexOf("⟦"), to: marked.indexOf("⟧") - 1 };
		expect(applyTransform(marked.replace(/[⟦⟧]/g, ""), range, text)).toBe(
			expected,
		);
	});

	it("refuses a range that leaves the text after it in a code block", () => {
		const text = "```\ncode\n```\n\nAfter that.\n";
		const range = { from: text.indexOf("de"), to: text.indexOf(" that") };
		expect(() => applyTransform(text, range, "x")).toThrow();
	});

	it("throws on a reversed range", () => {
		expect(() => applyTransform(doc, { from: 9, to: 4 }, "x")).toThrow();
	});

	it("throws on an out-of-range bound", () => {
		expect(() =>
			applyTransform(doc, { from: 0, to: doc.length + 5 }, "x"),
		).toThrow();
		expect(() => applyTransform(doc, { from: -1, to: 3 }, "x")).toThrow();
	});

	it("throws on non-integer bounds", () => {
		expect(() => applyTransform(doc, { from: 0.5, to: 3 }, "x")).toThrow();
	});
});

describe("applyTransform → patch round-trip (the AI result becomes a valid node)", () => {
	// Proves: applyPatch(doc, encodePatch(computePatch(doc, applyTransform(...)))) === applyTransform(...)
	const doc = "# Title\n\nThe quick brown fox jumps over the lazy dog.\n";

	const cases: { range: TransformRange; aiText: string }[] = [
		{ range: { from: 13, to: 24 }, aiText: "swift red" }, // mid
		{ range: { from: 0, to: 1 }, aiText: "=" }, // start
		{ range: { from: doc.length - 1, to: doc.length }, aiText: "" }, // end deletion
		{ range: { from: 9, to: 9 }, aiText: "INSERTED " }, // zero-width insert
	];

	for (const { range, aiText } of cases) {
		it(`round-trips for range ${range.from}..${range.to}`, () => {
			const next = applyTransform(doc, range, aiText);
			const patch = encodePatch(computePatch(doc, next));
			expect(applyPatch(doc, patch)).toBe(next);
		});
	}
});
