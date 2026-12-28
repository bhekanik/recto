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

it("toggles italic cleanly on bold-italic, underscore-bold, and multi-span italics", async () => {
	const ref = createRef<CodeMirrorEditorHandle>();
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	root.render(
		createElement(CodeMirrorEditor, {
			ref,
			vimEnabled: false,
			localText: "hello world",
		}),
	);
	const view = await vi.waitFor(() => {
		const mounted = ref.current?.getCmView();
		if (!mounted) throw new Error("not mounted");
		return mounted;
	});
	vi.spyOn(view, "focus").mockImplementation(() => {});

	view.dispatch({ selection: { anchor: 0, head: 5 } });
	ref.current?.runFormat("bold");
	expect(view.state.doc.toString()).toBe("**hello** world");
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("***hello*** world");
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("**hello** world");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "***hello*** world",
		},
		selection: { anchor: 0, head: 11 },
	});
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("**hello** world");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "__hello__ world",
		},
		selection: { anchor: 2, head: 7 },
	});
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("__*hello*__ world");
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("__hello__ world");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "__hello__ world",
		},
		selection: { anchor: 0, head: 9 },
	});
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("*__hello__* world");
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("__hello__ world");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "_a_ and _b_",
		},
		selection: { anchor: 0, head: 11 },
	});
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("*_a_ and _b_*");

	for (const sample of [
		"**cats**, **dogs**",
		"**a**—**b**",
		"**a**; **b**",
		"__a__, __b__",
	]) {
		view.dispatch({
			changes: {
				from: 0,
				to: view.state.doc.length,
				insert: sample,
			},
			selection: { anchor: 0, head: sample.length },
		});
		ref.current?.runFormat("bold");
		expect(view.state.doc.toString()).toBe(`**${sample}**`);
	}

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "__foo__bar__",
		},
		selection: { anchor: 0, head: 12 },
	});
	ref.current?.runFormat("bold");
	expect(view.state.doc.toString()).toBe("foo__bar");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "~~a~~ and ~~b~~",
		},
		selection: { anchor: 0, head: 15 },
	});
	ref.current?.runFormat("strike");
	expect(view.state.doc.toString()).toBe("~~a and b~~");
	ref.current?.runFormat("strike");
	expect(view.state.doc.toString()).toBe("a and b");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "\\~~a~~ and ~~b~~",
		},
		selection: { anchor: 0, head: 16 },
	});
	ref.current?.runFormat("strike");
	expect(view.state.doc.toString()).toBe("~~\\~~a~~ and b~~");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "~~a~~ and ~~b",
		},
		selection: { anchor: 0, head: 13 },
	});
	ref.current?.runFormat("strike");
	expect(view.state.doc.toString()).toBe("~~a and ~~b~~");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "*a* and *b*",
		},
		selection: { anchor: 0, head: 11 },
	});
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("**a* and *b**");
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("*a* and *b*");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "**a* and *b**",
		},
		selection: { anchor: 0, head: 13 },
	});
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("*a* and *b*");

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: "snake_case_name",
		},
		selection: { anchor: 6, head: 10 },
	});
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("snake_*case*_name");
	ref.current?.runFormat("italic");
	expect(view.state.doc.toString()).toBe("snake_case_name");

	root.unmount();
});
