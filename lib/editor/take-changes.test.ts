import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeMarkdown } from "@/lib/markdown";
import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "./codemirror/editor";
import { MilkdownEditor, type MilkdownEditorHandle } from "./milkdown";
import * as applyChange from "./milkdown/apply-change";

let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
	act(() => root.unmount());
	document.body.replaceChildren();
});

async function openRich() {
	const ref = createRef<MilkdownEditorHandle>();
	await act(async () => root.render(createElement(MilkdownEditor, { ref })));
	await vi.waitFor(() => expect(ref.current?.getPmView()).toBeTruthy());
	const handle = ref.current;
	const view = handle?.getPmView();
	if (!handle || !view) throw new Error("the editor is not ready");
	return {
		handle,
		type: (keys: string) =>
			act(() => {
				for (const key of keys) {
					const enter = new KeyboardEvent("keydown", {
						key: "Enter",
						shiftKey: key === "\v",
					});
					if (key !== "\n" && key !== "\v") {
						view.dispatch(view.state.tr.insertText(key));
					} else {
						view.someProp("handleKeyDown", (press) => press(view, enter));
					}
				}
			}),
	};
}

describe("Rich shows another device's changes around the writer's caret", () => {
	it.each([
		["a space after a word", "One.\n", "One.", " two "],
		["a new paragraph", "One.\n", "One.", "\n"],
		["a space in a new paragraph", "One.\n", "One.", "\n "],
		["two new paragraphs", "One.\n", "One.", "\n\n"],
		["a new line in a paragraph", "One.\n", "One.", "\v"],
		["a space in a heading", "# One\n", "One", " "],
		["a new paragraph under a heading", "# One\n", "One", "\n"],
		["a new list item", "- one\n", "one", "\n"],
		["a paragraph after a list", "- one\n", "one", "\n\n"],
		["a new paragraph in a quote", "> one\n", "one", "\n"],
		["a space before another paragraph", "One.\n\nLast.\n", "One.", " "],
		["a paragraph before another", "One.\n\nLast.\n", "One.", "\n"],
		["a blank paragraph before another", "One.\n\nLast.\n", "One.", "\n "],
		["a space in a sentence", "One three.\n", "One", " "],
		["a space in a table", "| a |\n| - |\n| c |\n", "c", " "],
		["a space after bold text", "One **two**\n", "two", " "],
		[
			"a new line after a reference link",
			"See [one][r].\n\n[r]: https://example.com/\n",
			"See [one][r].",
			"\v",
		],
		["a new line in an underlined heading", "One\n===\n\nTwo.\n", "One", "\v"],
		["a letter at the start of a paragraph", "*One* two.\n", "", "a"],
	])("%s", async (_, saved, before, first) => {
		const { handle, type } = await openRich();
		const typeBoth = (takeChanges: () => void) => {
			act(() => handle.seed(saved, { programmatic: true }));
			handle.importMarkdownCaret?.(
				saved,
				saved.indexOf(before) + before.length,
			);
			type(first);
			act(takeChanges);
			type("next");
			return handle.getCanonicalMarkdown();
		};
		const alone = typeBoth(() => {});
		expect(alone).toContain("next");
		const joined = typeBoth(() =>
			handle.takeChanges?.(`Start\n\n${handle.getCanonicalMarkdown()}`),
		);
		expect(joined).toBe(`Start\n\n${alone}`);
	});
});

it("shows the other device's first words in an empty Rich document as they are", async () => {
	const { handle } = await openRich();
	act(() => handle.takeChanges?.("Start\n"));
	expect(handle.getPmView()?.state.doc.toString()).toBe(
		'doc(paragraph("Start"))',
	);
});

describe("Rich shows only text that the other device's version holds", () => {
	const TITLED = "---\ntitle: Draft\n---\n";
	it.each([
		["a body under a title", TITLED, `${TITLED}\nBody.\n`],
		["code in place of a title", TITLED, "```py\nif x:\nprint(1)\n```\n"],
		[
			"the character that marks the caret",
			"a \ue002 b\n",
			"Start.\n\na \ue002 b\n",
		],
	])("%s", async (_, saved, incoming) => {
		const { handle } = await openRich();
		act(() => handle.seed(saved, { programmatic: true }));
		act(() => handle.takeChanges?.(incoming));
		const shown = handle.getPmView()?.state.doc;
		expect(handle.getCanonicalMarkdown()).toBe(incoming);
		act(() => handle.seed("", { programmatic: true }));
		act(() => handle.seed(incoming, { programmatic: true }));
		expect(shown?.toString()).toBe(handle.getPmView()?.state.doc.toString());
	});
});

describe("Incremental remote join preserves untouched blocks and ADR-43 source", () => {
	const SENTENCES = [
		"The quiet river carried small boats past the old stone mill.",
		"A **steady** pace matters more than a sudden burst of *inspiration*.",
		"See [the notes](https://example.com/notes) for the longer argument.",
		"Readers notice rhythm long before they notice vocabulary.",
	];

	function largeDraft(size: number, nonCanonical = false): string {
		let text = nonCanonical
			? "* one\n\n* two\n\nPlain *old* words.\n\n"
			: "## Section 1\n\n";
		for (let i = 0; text.length < size; i++) {
			text += `${SENTENCES.map((_, j) => SENTENCES[(i + j) % 4]).join(" ")}\n\n`;
		}
		return `${text.trimEnd()}\n`;
	}

	it("reuses untouched ProseMirror blocks and keeps ADR-43 formatting on a remote append", async () => {
		const saved = largeDraft(20_000, true);
		const { handle, type } = await openRich();
		act(() => handle.seed(saved, { programmatic: true }));
		const view = handle.getPmView();
		if (!view) throw new Error("missing pm view");
		const beforeUntouched = view.state.doc.child(0);
		const beforeMiddle = view.state.doc.child(5);

		handle.importMarkdownCaret?.(saved, saved.indexOf("Plain") + 5);
		type(" localwords");
		const local = handle.getCanonicalMarkdown();
		const joined = `${local}\nremotewords from the other window\n`;

		act(() => handle.takeChanges?.(joined));

		const afterDoc = view.state.doc;
		expect(afterDoc.child(0)).toBe(beforeUntouched);
		expect(afterDoc.child(5)).toBe(beforeMiddle);
		expect(handle.getCanonicalMarkdown()).toBe(joined);
		expect(handle.getCanonicalMarkdown()).toContain("* one\n\n* two");
		expect(handle.getCanonicalMarkdown()).toContain("localwords");
		expect(handle.getCanonicalMarkdown()).toContain(
			"remotewords from the other window",
		);
		type(" more");
		expect(handle.getCanonicalMarkdown()).toContain("localwords more");
		expect(handle.getCanonicalMarkdown()).toContain("* one\n\n* two");
	});

	it("handles concurrent edits in a non-last paragraph incrementally without falling back", async () => {
		const saved = normalizeMarkdown(largeDraft(20_000, false));
		const { handle, type } = await openRich();
		act(() => handle.seed(saved, { programmatic: true }));
		const view = handle.getPmView();
		if (!view) throw new Error("missing pm view");
		const lastBlockBefore = view.state.doc.child(view.state.doc.childCount - 1);

		const target = "old stone mill.";
		handle.importMarkdownCaret?.(saved, saved.indexOf(target) + target.length);
		type(" localwords");
		const local = handle.getCanonicalMarkdown();
		const joined = local.replace("The quiet river", "The calm quiet river");

		const spy = vi.spyOn(applyChange, "applyIncrementalBody");
		try {
			act(() => handle.takeChanges?.(joined));
			expect(spy).toHaveBeenCalledTimes(1);
			expect(spy.mock.results[0]?.value).toEqual({
				mode: "source",
				canonical: true,
			});
		} finally {
			spy.mockRestore();
		}

		expect(view.state.doc.child(view.state.doc.childCount - 1)).toBe(
			lastBlockBefore,
		);
		expect(handle.getCanonicalMarkdown()).toBe(joined);
		type(" after");
		expect(handle.getCanonicalMarkdown()).toContain("localwords after");
		expect(handle.getCanonicalMarkdown()).toContain("The calm quiet river");
	});

	it("preserves bold marks when a concurrent edit lands in the same non-last paragraph", async () => {
		const saved = normalizeMarkdown(largeDraft(20_000, false));
		const { handle, type } = await openRich();
		act(() => handle.seed(saved, { programmatic: true }));
		const target = "**stea";
		handle.importMarkdownCaret?.(saved, saved.indexOf(target) + target.length);
		type("X");
		const local = handle.getCanonicalMarkdown();
		const joined = local.replace("The quiet river", "The swift river");

		const spy = vi.spyOn(applyChange, "applyIncrementalBody");
		try {
			act(() => handle.takeChanges?.(joined));
			expect(spy).toHaveBeenCalledTimes(1);
			expect(spy.mock.results[0]?.value).toEqual({
				mode: "source",
				canonical: true,
			});
		} finally {
			spy.mockRestore();
		}

		type("Y");
		expect(handle.getCanonicalMarkdown()).toContain("**steaXYdy**");
		expect(handle.getCanonicalMarkdown()).toContain("The swift river");
	});

	it("marks canonical state after an incremental canonical bridge transition", async () => {
		const nonCanonical = "* one\n\n* two\n\nPlain *old* words.\n";
		const canonical = normalizeMarkdown(nonCanonical);
		const { handle, type } = await openRich();
		act(() => handle.seed(nonCanonical, { programmatic: true }));
		expect(handle.getCanonicalMarkdown()).toBe(nonCanonical);

		const spy = vi.spyOn(applyChange, "applyIncrementalBody");
		try {
			act(() => handle.takeChanges?.(canonical));
			expect(spy).toHaveBeenCalledTimes(1);
			expect(spy.mock.results[0]?.value).toEqual({
				mode: "canonical",
				canonical: true,
			});
		} finally {
			spy.mockRestore();
		}

		expect(handle.getCanonicalMarkdown()).toBe(canonical);
		handle.importMarkdownCaret?.(canonical, canonical.indexOf("words.") + 6);
		type(" ");
		expect(handle.getCanonicalMarkdown()).toBe(canonical);
	});

	it("applies a 100 KB Raw remote join incrementally with caret intact", async () => {
		const saved = normalizeMarkdown(largeDraft(100_000, false));
		const { handle, view } = await openRaw(saved);
		const localPos =
			saved.indexOf("old stone mill.") + "old stone mill.".length;
		view.dispatch({
			changes: { from: localPos, insert: " localwords" },
			selection: { anchor: localPos + " localwords".length },
		});
		const local = handle.getCanonicalMarkdown();
		const joined = `${local}\nremotewords from the other window\n`;

		const t0 = performance.now();
		act(() => handle.takeChanges?.(joined));
		const ms = performance.now() - t0;

		expect(ms).toBeLessThan(200);
		expect(view.state.doc.toString()).toBe(joined);
		expect(handle.getCanonicalMarkdown()).toBe(joined);
		expect(view.state.selection.main.head).toBe(
			localPos + " localwords".length,
		);
	});
});

async function openRaw(text: string, vimEnabled = false) {
	const ref = createRef<CodeMirrorEditorHandle>();
	await act(async () =>
		root.render(createElement(CodeMirrorEditor, { ref, vimEnabled })),
	);
	const view = ref.current?.getCmView();
	if (!ref.current || !view) throw new Error("the editor is not ready");
	view.dispatch({
		changes: { from: 0, insert: text },
		selection: { anchor: text.length },
	});
	return { handle: ref.current, view };
}

describe("Raw puts another device's changes in the text as it was typed", () => {
	it.each([
		["a space", "One "],
		["a new line", "One\n"],
		["empty lines", "One\n\n\n"],
		["unfinished bold", "One **tw"],
		["an unfinished link", "One [two](htt"],
		["a new list item", "- one\n- "],
		["an open code block", "```js\nlet a"],
	])("%s", async (_, text) => {
		const { handle, view } = await openRaw(text);
		const typed = handle.getCanonicalMarkdown();
		act(() => handle.takeChanges?.(`Start\n\n${typed}`));
		const { head } = view.state.selection.main;
		expect(view.state.sliceDoc(0, head)).toBe(`Start\n\n${text}`);
	});

	it("shows the canonical text where the typed text can't take the changes", async () => {
		const { handle, view } = await openRaw("```js\nlet a");
		act(() => handle.takeChanges?.("```js\nlet a\n```\n\nStart\n"));
		expect(view.state.doc.toString()).toBe("```js\nlet a\n```\n\nStart\n");
		expect(view.state.selection.main.head).toBe("```js\nlet a".length);
	});

	it.each([
		["a blank buffer", "", "Hello.\n"],
		["empty lines", "\n\n", "Hello.\n"],
		["a written-out space", "One ", "Start.\n\nOne&#x20;\n"],
	])("shows the text as it is over %s", async (_, text, incoming) => {
		for (const vimEnabled of [false, true]) {
			const { handle, view } = await openRaw(text, vimEnabled);
			act(() => handle.takeChanges?.(incoming));
			expect(view.state.doc.toString()).toBe(incoming);
			act(() => root.unmount());
			root = createRoot(
				document.body.appendChild(document.createElement("div")),
			);
		}
	});
});
