import { createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CodeMirrorEditor, type CodeMirrorEditorHandle } from "./editor";

it("deletes all the selected text, not only the lines on screen", async () => {
	const ref = createRef<CodeMirrorEditorHandle>();
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	root.render(createElement(CodeMirrorEditor, { ref, vimEnabled: false }));
	const view = await vi.waitFor(() => {
		const mounted = ref.current?.getCmView();
		if (!mounted) throw new Error("not mounted");
		return mounted;
	});
	ref.current?.seed("A line of the draft.\n\n".repeat(500));

	view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
	view.contentDOM.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "Backspace",
			keyCode: 8,
			bubbles: true,
			cancelable: true,
		}),
	);

	expect(view.state.doc.length).toBe(0);
	root.unmount();
});
