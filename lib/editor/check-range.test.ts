import { getCM, Vim } from "@replit/codemirror-vim";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const roots: Root[] = [];

afterEach(async () => {
	await act(async () => {
		for (const root of roots.splice(0)) root.unmount();
	});
	document.body.replaceChildren();
});

function mount(): Root {
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	roots.push(root);
	return root;
}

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

function openCode(vimEnabled: boolean, draft = DRAFT) {
	const ref = createRef<CodeMirrorEditorHandle>();
	const root = mount();
	act(() => root.render(createElement(CodeMirrorEditor, { ref, vimEnabled })));
	const handle = ref.current;
	act(() => handle?.seed(draft));
	const view = handle?.getCmView();
	if (!handle || !view) throw new Error("the code editor is not ready");
	return { handle, view };
}

async function openRich(draft = DRAFT) {
	const ref = createRef<MilkdownEditorHandle>();
	const root = mount();
	await act(async () => root.render(createElement(MilkdownEditor, { ref })));
	const handle = ref.current;
	act(() => handle?.seed(draft));
	const view = handle?.getPmView();
	if (!handle || !view) throw new Error("the Rich editor is not ready");
	return { handle, view };
}

function wordsOf(handle: EditorHandle, id: string) {
	const markdown = handle.getCanonicalMarkdown();
	const range = handle.checks?.rangeIn(id, markdown);
	return range && markdown.slice(range.from, range.to);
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
		expect(wordsOf(handle, id)).toBe("various");
		expect(dispatch).not.toHaveBeenCalled();
		expect(modes()).toEqual(before);
		expect(view.state.selection).toBe(selection);
	});

	it("is read in Rich without a transaction, so the chosen bold stays on", async () => {
		const { handle, view } = await openRich();
		const id = markVarious(handle);
		const { strong } = view.state.schema.marks;
		if (!strong) throw new Error("no bold");
		act(() => view.dispatch(view.state.tr.addStoredMark(strong.create())));
		const state = view.state;
		const dispatch = vi.spyOn(view, "dispatch");
		expect(wordsOf(handle, id)).toBe("**various**");
		expect(dispatch).not.toHaveBeenCalled();
		expect(view.state).toBe(state);
		expect(view.state.storedMarks).toHaveLength(1);
	});

	const LINK = "\n\n[1]: https://example.com/a/very/long/url/path/here\n";
	it.each([
		[
			"in the paragraph of a reference link",
			`See [the long documentation page][1] for various forms.\n\nKeep this second paragraph untouched.${LINK}`,
		],
		[
			"in the sentence of a reference link",
			`See [the guide][1] for various forms. Keep this second sentence untouched completely.${LINK}`,
		],
		[
			"in the row of a reference link",
			`| A | B | C |\n| - | - | - |\n| See [docs][1]. | It has various forms. | Keep this third cell untouched. |${LINK}`,
		],
		[
			"in the list of a reference link",
			`- See [docs][1] here.\n- It has various forms.\n- Keep item three untouched.${LINK}`,
		],
		[
			"after a footnote and an image",
			"One[^1] ![A cat](https://a.b/c.png) and various forms.\n\n[^1]: A note.\n\nEnd.\n",
		],
	])("is exact %s, in Rich and in Raw", async (_where, draft) => {
		for (const { handle } of [await openRich(draft), openCode(false, draft)]) {
			const id = markVarious(handle);
			const markdown = handle.getCanonicalMarkdown();
			const from = markdown.indexOf("various");
			expect(handle.checks?.rangeIn(id, markdown)).toEqual({
				from,
				to: from + "various".length,
			});
		}
	});

	it("is the whole of a link that holds only the marked word", async () => {
		const draft = "See [various][] here.\n\n[various]: https://a.b\n";
		const rich = (await openRich(draft)).handle;
		const raw = openCode(false, draft).handle;
		expect(wordsOf(rich, markVarious(rich))).toBe("[various][]");
		expect(wordsOf(raw, markVarious(raw))).toBe("various");
	});

	it("is not given for another text", async () => {
		const { handle } = await openRich();
		const id = markVarious(handle);
		expect(
			handle.checks?.rangeIn(id, `It has various words.\n\n${DRAFT}`),
		).toBeNull();
	});
});
