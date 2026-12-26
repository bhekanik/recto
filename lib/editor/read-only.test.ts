import { EditorView } from "@codemirror/view";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "./codemirror/editor";
import { MilkdownEditor, type MilkdownEditorHandle } from "./milkdown";

const TEXT = "A line of text.\n";
let root: Root;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
	act(() => root.unmount());
	document.body.replaceChildren();
});

function mount() {
	root = createRoot(document.body.appendChild(document.createElement("div")));
}

it("Rich text shows a seed while it is read only, and takes no other change", async () => {
	mount();
	const ref = createRef<MilkdownEditorHandle>();
	const onChange = vi.fn();
	const render = (readOnly: boolean) =>
		act(() =>
			root.render(createElement(MilkdownEditor, { ref, onChange, readOnly })),
		);
	render(true);
	await vi.waitFor(() =>
		act(async () => expect(ref.current?.getPmView()).toBeTruthy()),
	);
	const type = () =>
		act(() => {
			const view = ref.current?.getPmView();
			view?.dispatch(view.state.tr.insertText("New ", 1));
		});
	act(() => ref.current?.seed(TEXT, { programmatic: true }));
	type();
	expect(ref.current?.getPmView()?.editable).toBe(false);
	expect(ref.current?.getCanonicalMarkdown()).toBe(TEXT);

	render(false);
	expect(ref.current?.getPmView()?.editable).toBe(true);
	type();
	expect(ref.current?.getCanonicalMarkdown()).toBe(`New ${TEXT}`);
});

it("Raw shows a seed while it is read only, and takes no other change", () => {
	mount();
	const ref = createRef<CodeMirrorEditorHandle>();
	const render = (readOnly: boolean) =>
		act(() =>
			root.render(
				createElement(CodeMirrorEditor, { ref, vimEnabled: false, readOnly }),
			),
		);
	render(true);
	const view = () => {
		const code = document.querySelector<HTMLElement>(".cm-content");
		const found = code && EditorView.findFromDOM(code);
		if (!found) throw new Error("no editor");
		return found;
	};
	const type = () =>
		act(() => view().dispatch({ changes: { from: 0, insert: "New " } }));
	act(() => ref.current?.seed(TEXT, { programmatic: true }));
	type();
	expect(view().contentDOM.contentEditable).toBe("false");
	expect(ref.current?.getCanonicalMarkdown()).toBe(TEXT);

	render(false);
	expect(view().contentDOM.contentEditable).toBe("true");
	type();
	expect(ref.current?.getCanonicalMarkdown()).toBe(`New ${TEXT}`);
});
