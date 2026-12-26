import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
	defaultValueCtx,
	Editor,
	editorViewCtx,
	rootCtx,
} from "@milkdown/core";
import { commonmark } from "@milkdown/preset-commonmark";
import { gfm } from "@milkdown/preset-gfm";
import { $prose, getMarkdown } from "@milkdown/utils";
import { describe, expect, it } from "vitest";

import type { CheckSurface } from "@/lib/editor/checks";
import {
	checksExtension,
	codeMirrorChecks,
} from "@/lib/editor/codemirror/checks";
import { checksPlugin, milkdownChecks } from "@/lib/editor/milkdown/checks";
import type { Issue } from "@/lib/proofing/types";

type Harness = {
	checks: CheckSurface;
	markdown: () => string;
	insertAtStart: (text: string) => void;
	marked: () => string[];
};

const HARNESSES: [string, (markdown: string) => Promise<Harness>][] = [
	[
		"rich",
		async (markdown) => {
			const root = document.createElement("div");
			document.body.append(root);
			const editor = await Editor.make()
				.config((ctx) => {
					ctx.set(rootCtx, root);
					ctx.set(defaultValueCtx, markdown);
				})
				.use(commonmark)
				.use(gfm)
				.use($prose(() => checksPlugin()))
				.create();
			const view = editor.ctx.get(editorViewCtx);
			return {
				checks: milkdownChecks(() => view),
				markdown: () => editor.action(getMarkdown()).trim(),
				insertAtStart: (text) =>
					view.dispatch(view.state.tr.insertText(text, 1)),
				marked: () => markedText(root),
			};
		},
	],
	[
		"raw",
		async (markdown) => {
			const view = new EditorView({
				state: EditorState.create({
					doc: markdown,
					extensions: checksExtension(),
				}),
				parent: document.body,
			});
			return {
				checks: codeMirrorChecks(() => view),
				markdown: () => view.state.doc.toString(),
				insertAtStart: (text) =>
					view.dispatch({ changes: { from: 0, insert: text } }),
				marked: () => markedText(view.dom),
			};
		},
	],
];

function markedText(root: HTMLElement): string[] {
	return [...root.querySelectorAll(".recto-check")].map(
		(element) => element.textContent ?? "",
	);
}

function issueFor(
	source: string,
	text: string,
	replacement: string,
	nth = 0,
): Issue {
	let from = source.indexOf(text);
	for (let i = 0; i < nth; i++) from = source.indexOf(text, from + 1);
	const to = from + text.length;
	return {
		id: `${text}-${nth}`,
		key: text,
		rule: "test",
		category: "spelling",
		message: "",
		text,
		from,
		to,
		fixes: [{ from, to, text: replacement }],
	};
}

function mark(
	checks: CheckSurface,
	text: string,
	replacement: string,
	nth = 0,
) {
	const source = checks.read();
	if (!source) throw new Error("no source");
	const issue = issueFor(source.markdown, text, replacement, nth);
	expect(issue.from).toBeGreaterThanOrEqual(0);
	expect(source.show([issue])).toBe(true);
	return issue;
}

describe.each(HARNESSES)("writing checks in the %s editor", (name, open) => {
	it("marks the right one of two identical words and fixes only that one", async () => {
		const editor = await open("One teh here.\n\nTwo teh there.");
		const issue = mark(editor.checks, "teh", "the", 1);
		expect(editor.marked()).toEqual(["teh"]);
		const fix = issue.fixes[0];
		expect(fix && editor.checks.replace(issue, fix)).toBe(true);
		expect(editor.markdown()).toBe("One teh here.\n\nTwo the there.");
		expect(editor.marked()).toEqual([]);
	});

	it("still fixes the word after text is added before it", async () => {
		const editor = await open("One teh here.");
		const issue = mark(editor.checks, "teh", "the");
		editor.insertAtStart("Now ");
		const fix = issue.fixes[0];
		expect(fix && editor.checks.replace(issue, fix)).toBe(true);
		expect(editor.markdown()).toBe("Now One the here.");
	});

	it("refuses marks for text that changed after it was read", async () => {
		const editor = await open("One teh here.");
		const source = editor.checks.read();
		editor.insertAtStart("Now ");
		expect(source?.show([issueFor("One teh here.", "teh", "the")])).toBe(false);
		expect(editor.marked()).toEqual([]);
	});

	it("keeps bold text bold when it is fixed", async () => {
		const editor = await open("One **teh** here.");
		const issue = mark(editor.checks, "teh", "the");
		const fix = issue.fixes[0];
		expect(fix && editor.checks.replace(issue, fix)).toBe(true);
		expect(editor.markdown()).toBe("One **the** here.");
	});

	it("removes a word with the space before it", async () => {
		const editor = await open("She quickly ran.");
		const source = editor.checks.read();
		const issue = issueFor(source?.markdown ?? "", "quickly", "");
		const fix = { from: issue.from - 1, to: issue.to, text: "" };
		const removable = { ...issue, fixes: [fix] };
		source?.show([removable]);
		expect(editor.checks.replace(removable, fix)).toBe(true);
		expect(editor.markdown()).toBe("She ran.");
	});

	it("adds text after a mark without replacing it", async () => {
		const editor = await open("A test,with luck.");
		const source = editor.checks.read();
		const issue = issueFor(source?.markdown ?? "", ",", "");
		const fix = { from: issue.to, to: issue.to, text: " " };
		const spaced = { ...issue, fixes: [fix] };
		source?.show([spaced]);
		expect(editor.checks.replace(spaced, fix)).toBe(true);
		expect(editor.markdown()).toBe("A test, with luck.");
	});

	it("walks from the caret to the next mark and wraps round", async () => {
		const editor = await open("One teh here thsi end.");
		const source = editor.checks.read();
		const text = source?.markdown ?? "";
		const first = issueFor(text, "teh", "the");
		const second = issueFor(text, "thsi", "this");
		source?.show([first, second]);
		const both = new Set([first.id, second.id]);
		editor.checks.reveal(first.id);
		expect(editor.checks.next(both)).toBe(first.id);
		expect(editor.checks.next(new Set([second.id]))).toBe(second.id);
		editor.checks.reveal(second.id);
		expect(editor.checks.next(new Set([first.id]))).toBe(first.id);
		expect(editor.checks.next(new Set())).toBeNull();
	});

	it("clears every mark", async () => {
		const editor = await open("One teh here.");
		mark(editor.checks, "teh", "the");
		editor.checks.clear();
		expect(editor.marked()).toEqual([]);
	});

	if (name === "rich")
		it("reads structure and special characters as Markdown", async () => {
			const editor = await open(
				[
					"## A title",
					"",
					"Snake\\_case, `code()` and a [link](https://a.b/c).",
					"",
					"- first",
					"- second",
					"",
					"```",
					"skipped",
					"```",
					"",
					"Flag<!--flag: note--> end.",
				].join("\n"),
			);
			expect(editor.checks.read()?.markdown).toBe(
				[
					"## A title",
					"",
					"Snake\\_case, `code()` and a link.",
					"",
					"- first",
					"",
					"- second",
					"",
					"Flag<!--flag: note--> end.",
				].join("\n"),
			);
		});
});
