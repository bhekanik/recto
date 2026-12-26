import { EditorView } from "@codemirror/view";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { EMPTY_META } from "@/lib/markdown";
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
	vi.restoreAllMocks();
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
	act(() => ref.current?.setMeta({ ...EMPTY_META, title: "New" }));
	expect(ref.current?.getPmView()?.editable).toBe(false);
	expect(ref.current?.getCanonicalMarkdown()).toBe(TEXT);
	expect(onChange).not.toHaveBeenCalled();

	render(false);
	expect(ref.current?.getPmView()?.editable).toBe(true);
	type();
	expect(ref.current?.getCanonicalMarkdown()).toBe(`New ${TEXT}`);
});

it("Raw shows a seed while it is read only, and takes no other change", () => {
	vi.spyOn(EditorView.prototype, "posAtCoords").mockReturnValue(0);
	mount();
	const ref = createRef<CodeMirrorEditorHandle>();
	const onUploadImage = vi.fn(() => new Promise<never>(() => {}));
	const render = (readOnly: boolean) =>
		act(() =>
			root.render(
				createElement(CodeMirrorEditor, {
					ref,
					vimEnabled: false,
					onUploadImage,
					readOnly,
				}),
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
	const file = new File(["x"], "x.png", { type: "image/png" });
	const giveImage = () => {
		const paste = new Event("paste", { bubbles: true, cancelable: true });
		const drop = new Event("drop", { bubbles: true, cancelable: true });
		const items = [{ type: file.type, getAsFile: () => file }];
		Object.assign(paste, { clipboardData: { items, getData: () => "" } });
		Object.assign(drop, { dataTransfer: { files: [file] } });
		for (const event of [paste, drop])
			act(() => view().contentDOM.dispatchEvent(event));
	};
	act(() => ref.current?.seed(TEXT, { programmatic: true }));
	type();
	giveImage();
	expect(onUploadImage).not.toHaveBeenCalled();
	expect(view().contentDOM.contentEditable).toBe("false");
	expect(ref.current?.getCanonicalMarkdown()).toBe(TEXT);

	render(false);
	expect(view().contentDOM.contentEditable).toBe("true");
	type();
	expect(ref.current?.getCanonicalMarkdown()).toBe(`New ${TEXT}`);
	giveImage();
	expect(onUploadImage).toHaveBeenCalledTimes(2);
});
