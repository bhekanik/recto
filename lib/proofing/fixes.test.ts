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
import { vim } from "@replit/codemirror-vim";
import { slimBinaryInlined } from "harper.js/slimBinaryInlined";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { CheckSurface } from "@/lib/editor/checks";
import {
	checksExtension,
	codeMirrorChecks,
} from "@/lib/editor/codemirror/checks";
import { checksPlugin, milkdownChecks } from "@/lib/editor/milkdown/checks";
import { runStyle, toResult } from "./check";
import { createProofreader, type Proofreader } from "./harper";
import type { CheckOptions, Issue } from "./types";

const OPTIONS: CheckOptions = {
	correctness: true,
	style: { passive: true, readability: true, adverb: true, weasel: true },
	variety: "british",
	audience: "general",
	dictionary: [],
	checksOff: [],
};

let proofreader: Proofreader;

beforeAll(async () => {
	vi.stubGlobal("WebAssembly", {
		...Object.fromEntries(
			Object.getOwnPropertyNames(WebAssembly).map((name) => [
				name,
				Reflect.get(WebAssembly, name),
			]),
		),
		instantiateStreaming: undefined,
	});
	proofreader = await createProofreader(slimBinaryInlined);
	vi.unstubAllGlobals();
}, 60_000);

type Open = {
	checks: CheckSurface;
	markdown: () => string;
	overwrite: (words: string, text: string) => void;
};

async function openRich(markdown: string): Promise<Open> {
	const root = document.body.appendChild(document.createElement("div"));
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
		overwrite(words, text) {
			const at = view.state.doc.textContent.indexOf(words) + 1;
			view.dispatch(view.state.tr.insertText(text, at, at + words.length));
		},
	};
}

function openCode(markdown: string, isVim: boolean): Open {
	const view = new EditorView({
		state: EditorState.create({
			doc: markdown,
			extensions: [isVim ? vim() : [], checksExtension()],
		}),
		parent: document.body,
	});
	return {
		checks: codeMirrorChecks(() => view),
		markdown: () => view.state.doc.toString(),
		overwrite(words, text) {
			const from = view.state.doc.toString().indexOf(words);
			view.dispatch({
				changes: { from, to: from + words.length, insert: text },
			});
		},
	};
}

async function showIssues({ checks }: Open): Promise<Issue[]> {
	const source = checks.read();
	if (!source) throw new Error("no source");
	const [style, engine] = await Promise.all([
		runStyle(source.markdown, OPTIONS),
		proofreader.proofread(source.markdown, OPTIONS),
	]);
	const { issues } = toResult(source.markdown, OPTIONS, style, engine);
	expect(source.show(issues)).toBe(true);
	return issues;
}

const LINK = "https://example.com";

const EDITORS: [string, (markdown: string) => Promise<Open>][] = [
	["Rich", openRich],
	["Raw", async (markdown) => openCode(markdown, false)],
	["Vim", async (markdown) => openCode(markdown, true)],
];

describe.each(EDITORS)("a correction in %s", (_name, open) => {
	it.each([
		[`Read [teh](${LINK}) now.`, `Read [the](${LINK}) now.`],
		[`I saw the [the](${LINK}) cat.`, `I saw [the](${LINK}) cat.`],
		[`Click [in order to](${LINK}) proceed.`, `Click [to](${LINK}) proceed.`],
		[
			`We could [of](${LINK}) gone home.`,
			`We could [have](${LINK}) gone home.`,
		],
		["I saw the **the** cat.", "I saw **the** cat."],
		["I saw **the** the cat.", "I saw **the** cat."],
		["I saw the *the* cat.", "I saw *the* cat."],
		["We could **of** gone home.", "We could **have** gone home."],
		["We **could** of gone home.", "We **could** have gone home."],
		["I saw **the the** cat.", "I saw **the** cat."],
	])("turns %j into %j", async (before, after) => {
		const editor = await open(before);
		const issue = (await showIssues(editor)).find(
			({ fixes }) => fixes.length > 0,
		);
		const fix = issue?.fixes[0];
		if (!issue || !fix) throw new Error("no correction was offered");
		expect(editor.checks.replace(issue, fix)).toBe(true);
		expect(editor.markdown()).toBe(after);
	});

	it.each([
		["; ", "A test; with luck."],
		[", ", "A test, with luck."],
	])("adds no space after the writer typed %j there", async (typed, after) => {
		const editor = await open("A test,with luck.");
		const issue = (await showIssues(editor)).find(({ fixes }) =>
			fixes.some(({ from, to }) => from === to),
		);
		const fix = issue?.fixes.find(({ from, to }) => from === to);
		if (!issue || !fix) throw new Error("no correction was offered");
		editor.overwrite(",", typed);
		expect(editor.checks.replace(issue, fix)).toBe(false);
		expect(editor.markdown()).toBe(after);
	});
});
