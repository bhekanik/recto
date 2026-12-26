import { createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "./codemirror/editor";
import type { FormatCommand } from "./format";
import { MilkdownEditor, type MilkdownEditorHandle } from "./milkdown";

let close = () => {};
afterEach(() => {
	close();
	document.body.replaceChildren();
});

async function open(kind: "rich" | "raw", markdown: string) {
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	close = () => root.unmount();
	if (kind === "rich") {
		const ref = createRef<MilkdownEditorHandle>();
		root.render(createElement(MilkdownEditor, { ref }));
		await vi.waitFor(() => expect(ref.current?.getPmView()).toBeTruthy());
		ref.current?.seed(markdown, { programmatic: true });
		return ref;
	}
	const ref = createRef<CodeMirrorEditorHandle>();
	root.render(createElement(CodeMirrorEditor, { ref, vimEnabled: false }));
	await vi.waitFor(() => expect(ref.current?.getCmView()).toBeTruthy());
	ref.current?.seed(markdown, { programmatic: true });
	return ref;
}

describe.each(["rich", "raw"] as const)("Normal text in %s", (kind) => {
	it.each<[string, FormatCommand, string]>([
		["# Title\n", "paragraph", "Title\n"],
		["### A **bold** title\n", "paragraph", "A **bold** title\n"],
		["Plain already\n", "paragraph", "Plain already\n"],
		["- item\n", "paragraph", "- item\n"],
		["> # Quoted title\n", "paragraph", "> Quoted title\n"],
		["## Title\n", "h2", "Title\n"],
		["## Title\n", "h1", "# Title\n"],
		["Plain\n", "h3", "### Plain\n"],
	])("%j then %s gives %j", async (before, command, after) => {
		const editor = await open(kind, before);
		editor.current?.runFormat(command);
		expect(editor.current?.getCanonicalMarkdown()).toBe(after);
	});
});
