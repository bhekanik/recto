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

it("toggles italic and bold with Mod-i and Mod-b", async () => {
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
	const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
	const press = (key: string) =>
		view.contentDOM.dispatchEvent(
			new KeyboardEvent("keydown", {
				key,
				ctrlKey: !mac,
				metaKey: mac,
				bubbles: true,
				cancelable: true,
			}),
		);

	ref.current?.seed("hello world");
	view.dispatch({ selection: { anchor: 0, head: 5 } });
	press("i");
	expect(view.state.doc.toString()).toBe("*hello* world\n");
	press("i");
	expect(view.state.doc.toString()).toBe("hello world\n");

	press("b");
	expect(view.state.doc.toString()).toBe("**hello** world\n");
	press("b");
	expect(view.state.doc.toString()).toBe("hello world\n");

	root.unmount();
});
