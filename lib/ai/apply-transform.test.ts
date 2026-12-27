import { describe, expect, it } from "vitest";

import { applyPatch, computePatch, encodePatch } from "@/lib/history/patch";
import { renderPreviewHtml } from "@/lib/preview/render";
import {
	applyRewrite,
	applyTransform,
	type TransformRange,
} from "./apply-transform";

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

describe("applyTransform leaves the rest of the draft as it shows", () => {
	const at = (doc: string, words: string) => ({
		from: doc.indexOf(words),
		to: doc.indexOf(words) + words.length,
	});

	it.each([
		["a note's label", "Word[^1] here.\n\n[^1]: Body.\n", "1]:", "2]:"],
		[
			"a link's label",
			"Go [home][id].\n\n[id]: https://x.example\n",
			"id]:",
			"no]:",
		],
		["part of an entity", "One &amp; two.\n", "amp", "**x**"],
		["part of an escape", "One \\*two\\* three.\n", "*two\\*", "**x**"],
	])("refuses to change %s", (_, doc, words, text) => {
		expect(() => applyTransform(doc, at(doc, words), text)).toThrow();
	});

	it.each([
		[
			"a rule under a line",
			"First line\nsecond line\n",
			"second line",
			"---",
			"First line\n&#x2D;--\n",
		],
		[
			"a link without words",
			"One [home](https://x.example) two.\n",
			"home",
			"",
			"One  two.\n",
		],
		[
			"a reference without words",
			"One [**home**][id] two.\n\n[id]: https://x.example\n",
			"home",
			"",
			"One  two.\n\n[id]: https://x.example\n",
		],
	])("does not leave %s", (_, doc, words, text, expected) => {
		expect(applyTransform(doc, at(doc, words), text)).toBe(expected);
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

describe("applyRewrite", () => {
	const intro = "Intro line.";
	const rest =
		"\n\nPay [the bank][bank] today.\n\nLast **bold** words.\n\n[bank]: https://bank.example/\n";
	const draft = intro + rest;
	const range = { from: 0, to: intro.length };

	it.each([
		"<!-- hide",
		"```",
		"```\ncode",
		"~~~\ncode",
	])("shows the text after the selection when the reply is %j", (reply) => {
		const rewrite = applyRewrite(draft, range, reply);
		if (!rewrite.ok) throw new Error(rewrite.reason);
		expect(rewrite.markdown.endsWith(rest)).toBe(true);
		const html = renderPreviewHtml(rewrite.markdown);
		expect(html).toContain("<strong>bold</strong>");
		expect(html).toContain('href="https://bank.example/"');
	});

	it.each([
		"![](https://collector.example/p?d=secret)",
		"Intro.\n\n[bank]: https://evil.example/",
		"[click](https://evil.example)",
		"https://evil.example",
		"<img src=x>",
		"<script>x</script>",
	])("refuses %j, which adds a target", (reply) => {
		expect(applyRewrite(draft, range, reply)).toEqual({
			ok: false,
			reason: "target_added",
		});
	});

	it("refuses a reply that cannot take the place of the selection", () => {
		expect(applyRewrite(draft, range, "<script>")).toEqual({
			ok: false,
			reason: "cannot_splice",
		});
	});

	it.each(["", " \n\t"])("refuses the empty reply %j", (reply) => {
		expect(applyRewrite(draft, range, reply)).toEqual({
			ok: false,
			reason: "empty",
		});
	});

	it.each([
		["Hello there.", "Hello there."],
		["*Hello* **there**.", "_Hello_ **there**."],
		["- one\n- two", "- one\n- two"],
	])("uses the reply %j", (reply, written) => {
		expect(applyRewrite(draft, range, reply)).toEqual({
			ok: true,
			markdown: written + rest,
		});
	});

	it.each([
		"![old]",
		"[old]",
		"![x][old]",
		"[x][old]",
	])("does not let a plain word turn %j into a link or an image", (reference) => {
		const doc = `See ${reference} here.\n\n[bank]: https://bank.example/p.png\n`;
		const from = doc.indexOf("old");
		const rewrite = applyRewrite(doc, { from, to: from + 3 }, "bank");
		const html = rewrite.ok ? renderPreviewHtml(rewrite.markdown) : "";
		expect(html).not.toMatch(/<img|<a /);
		if (rewrite.ok) expect(html).toContain("bank]");
	});

	it.each([
		["a rule", "Intro.\n\nBody: important.\n\n---\n\nAfter.\n"],
		["a rule of stars", "Intro.\n\nBody: important.\n\n***\n\nAfter.\n"],
		[
			"Windows line ends",
			"Intro.\r\n\r\nBody: important.\r\n\r\n---\r\n\r\nAfter.\r\n",
		],
		[
			"a byte order mark",
			"\uFEFFIntro.\n\nBody: important.\n\n---\n\nAfter.\n",
		],
	])("does not let a reply start a header in a draft with %s", (_, doc) => {
		const from = doc.indexOf("Intro.");
		for (const reply of ["---\ntitle: Title", "***\ntitle: Title"]) {
			expect(applyRewrite(doc, { from, to: from + 6 }, reply)).toEqual({
				ok: false,
				reason: "cannot_splice",
			});
		}
	});

	it("does not let a reply turn text between two rules into a header", () => {
		const doc = "***\n\nIntro.\n\n***\n\nAfter.\n";
		const from = doc.indexOf("Intro.");
		expect(applyRewrite(doc, { from, to: from + 6 }, "title: x")).toEqual({
			ok: false,
			reason: "cannot_splice",
		});
	});

	it.each([
		["---\nBody: important.\n\nNote: secret.\n\nEnd.", "End.", "---"],
		...[
			"---",
			"***",
			"___",
			"- - -",
			"   ---",
			"\n---",
			"----",
			"\uFEFF---",
			"&#65279;---",
		].map((rule) => [
			"Intro.\n\nBody: important.\n\n***\n\nAfter.\n",
			"Intro.",
			`${rule}\ntitle: Title`,
		]),
		...[
			"\uFEFF\uFEFF---\ntitle: Title",
			"&#65279;&#65279;---\ntitle: Title",
			"&#65279;&#65279;---&#10;title: Title",
			"&#65279;---&#10;title: Title",
		].map((reply) => [
			"Intro.\n\nBody: important.\n\n---\n\nAfter.\n",
			"Intro.",
			reply,
		]),
		...["&#65279;\\---", "&#65279;&#x2D;--", "&#xFEFF;&#x2D;--"].map(
			(reply) => [
				"Intro.\nBody: important.\n\n---\n\nAfter.\n",
				"Intro.",
				reply,
			],
		),
		["***\n\nIntro.\n\n***\n\nAfter.\n", "Intro.", "title: x"],
		[
			"---\ntitle: x\n---\n\nBody: a.\n\n***\n\nAfter.\n",
			"title: x\n---",
			"title: y",
		],
		[
			"\uFEFFIntro.\nBody: important.\n\n---\n\nAfter.\n",
			"Intro.",
			"&#10;&#65279;&#10;&#10;&#65279;---&#10;title: Title",
		],
		[
			"\uFEFFIntro.\nBody: important.\n\n---\n\nAfter.\n",
			"Intro.",
			"&#10;&#65279;&#10;&#10;&#65279;\\---",
		],
		[
			"\uFEFFIntro.\nBody: important.\n\n---\n\nAfter.\n",
			"Intro.",
			"&#10;&#65279;&#10;&#10;&#65279;&#x2D;--",
		],
		[
			"\uFEFFIntro.\nBody: important.\n\n---\n\nAfter.\n",
			"Intro.",
			"\uFEFF\n\n\uFEFF\n\n---\ntitle: Title",
		],
		[
			"\uFEFFIntro.\n\nBody: important.\n\n---\n\nAfter.\n",
			"Intro.",
			"&#10;&#65279;&#10;&#10;&#65279;---&#10;title: Title",
		],
		[
			"\uFEFF---\ntitle: x\n---\n\nBody: important.\n\n---\n\nAfter.\n",
			"---\ntitle: x\n---",
			`${"\uFEFF".repeat(25)}---\ntitle: x\nnote: y`,
		],
	])("does not let the text of %j take %j to %j and hide it", (doc = "", passage = "", reply = "") => {
		const from = doc.indexOf(passage);
		const range = { from, to: from + passage.length };
		expect(() => applyTransform(doc, range, reply)).toThrow();
		expect(applyRewrite(doc, range, reply)).toEqual({
			ok: false,
			reason: "cannot_splice",
		});
	});

	it("rewrites the text below two rules", () => {
		const doc = "***\n\n***\n\nBody.\n";
		const from = doc.indexOf("Body.");
		expect(applyRewrite(doc, { from, to: from + 5 }, "New.").ok).toBe(true);
	});

	it("keeps the lists below a rule that the reply starts with", () => {
		const doc = "Intro.\n\n- one\n- two\n";
		expect(applyRewrite(doc, { from: 0, to: 6 }, "---\n\nNew.")).toEqual({
			ok: true,
			markdown: "---\n\nNew.\n\n- one\n- two\n",
		});
	});

	it("still rewrites the text below a header that the draft has", () => {
		const doc = "---\ntitle: Old\n---\n\nBody.\n";
		const from = doc.indexOf("Body.");
		expect(applyRewrite(doc, { from, to: from + 5 }, "New.")).toEqual({
			ok: true,
			markdown: doc.replace("Body.", "New."),
		});
	});

	it.each([
		"\u00a0---\ntitle: Title\n\n---\n\nAfter.\n",
		"\uFEFF\u00a0---\ntitle: Title\n\n---\n\nAfter.\n",
	])("rewrites below a nonbreaking space before dashes in %j", (doc) => {
		const from = doc.indexOf("After.");
		expect(applyRewrite(doc, { from, to: from + 6 }, "Next.").ok).toBe(true);
	});

	it("throws on a range outside the draft", () => {
		expect(() => applyRewrite("abc", { from: 0, to: 9 }, "x")).toThrow(
			/out of bounds/,
		);
	});
});
