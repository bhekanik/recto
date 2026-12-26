import { getCM, Vim } from "@replit/codemirror-vim";
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "@/lib/editor/codemirror/editor";
import {
	MilkdownEditor,
	type MilkdownEditorHandle,
} from "@/lib/editor/milkdown";
import type { Issue } from "@/lib/proofing/types";
import type { EditorHandle } from "./handle";

const DRAFT = "A *first* line.\n\nIt has **various** forms.\n";

beforeEach(() => {
	// @ts-expect-error React's act environment flag is not in the DOM typings.
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

function markVarious({ checks }: EditorHandle): string {
	const source = checks?.read();
	if (!source) throw new Error("no source");
	const from = source.markdown.indexOf("various");
	const issue: Issue = {
		id: "various",
		key: "various",
		rule: "test",
		category: "weasel",
		message: "",
		text: "various",
		from,
		to: from + "various".length,
		fixes: [],
	};
	act(() => {
		source.show([issue]);
	});
	return issue.id;
}

function openCode(vimEnabled: boolean) {
	const ref = createRef<CodeMirrorEditorHandle>();
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	act(() => root.render(createElement(CodeMirrorEditor, { ref, vimEnabled })));
	const handle = ref.current;
	act(() => handle?.seed(DRAFT));
	const view = handle?.getCmView();
	if (!handle || !view) throw new Error("the code editor is not ready");
	return { handle, view };
}

describe("the Markdown place of a mark", () => {
	it.each([
		["linewise", ["V"]],
		["blockwise", ["<C-v>", "j"]],
		["characterwise", ["v", "e"]],
	])("is read without leaving Vim's %s visual mode", (_name, keys) => {
		const { handle, view } = openCode(true);
		const id = markVarious(handle);
		const cm = getCM(view);
		if (!cm) throw new Error("no Vim");
		act(() => {
			for (const key of keys) Vim.handleKey(cm, key, "user");
		});
		const modes = () => {
			const { visualMode, visualLine, visualBlock } = cm.state.vim ?? {};
			return { visualMode, visualLine, visualBlock };
		};
		const before = modes();
		expect(before.visualMode).toBe(true);
		const selection = view.state.selection;
		const dispatch = vi.spyOn(view, "dispatch");
		expect(handle.checks?.offsetOf(id)).toBe(
			handle.getCanonicalMarkdown().indexOf("various"),
		);
		expect(dispatch).not.toHaveBeenCalled();
		expect(modes()).toEqual(before);
		expect(view.state.selection).toBe(selection);
	});

	it("is read in Rich without a transaction, so the chosen bold stays on", async () => {
		const ref = createRef<MilkdownEditorHandle>();
		const root = createRoot(
			document.body.appendChild(document.createElement("div")),
		);
		await act(async () => root.render(createElement(MilkdownEditor, { ref })));
		const handle = ref.current;
		act(() => handle?.seed(DRAFT));
		const view = handle?.getPmView();
		if (!handle || !view) throw new Error("the Rich editor is not ready");
		const id = markVarious(handle);
		const { strong } = view.state.schema.marks;
		if (!strong) throw new Error("no bold");
		act(() => view.dispatch(view.state.tr.addStoredMark(strong.create())));
		const state = view.state;
		const dispatch = vi.spyOn(view, "dispatch");
		const markdown = handle.getCanonicalMarkdown();
		const at = handle.checks?.offsetOf(id) ?? -1;
		expect(markdown.slice(at).replace(/^\*+/, "")).toMatch(/^various/);
		expect(dispatch).not.toHaveBeenCalled();
		expect(view.state).toBe(state);
		expect(view.state.storedMarks).toHaveLength(1);
	});
});
