import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "@/lib/editor/codemirror/editor";
import type { EditorHandle } from "@/lib/editor/handle";
import {
	MilkdownEditor,
	type MilkdownEditorHandle,
} from "@/lib/editor/milkdown";
import { lazyModule } from "@/lib/loading/lazy-module";

import { LazyDialog } from "./lazy-dialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const TEXT = "Alpha beta.\n";
const MARKER = "FAKE-TEST-MARKER-211";

async function mount(mode: "rich" | "raw") {
	const rich = createRef<MilkdownEditorHandle>();
	const code = createRef<CodeMirrorEditorHandle>();
	const onChange = vi.fn();
	const module = lazyModule(() => new Promise<never>(() => {}));
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	onTestFinished(() => {
		act(() => root.unmount());
		host.remove();
	});
	const show = (open: boolean) =>
		act(async () =>
			root.render([
				mode === "rich"
					? createElement(MilkdownEditor, { key: "rich", ref: rich, onChange })
					: createElement(CodeMirrorEditor, {
							key: "raw",
							ref: code,
							vimEnabled: false,
							onChange,
						}),
				<LazyDialog key="dialog" module={module} open={open} onClose={() => {}}>
					{() => null}
				</LazyDialog>,
			]),
		);
	await show(false);
	if (mode === "rich") {
		await vi.waitFor(() => expect(rich.current?.getPmView()).toBeTruthy());
	}
	const handle: EditorHandle | null = rich.current ?? code.current;
	act(() => handle?.seed(TEXT, { programmatic: true }));
	const editable = host.querySelector<HTMLElement>("[contenteditable=true]");
	if (!editable) throw new Error("the editor did not open");
	editable.focus();
	document.getSelection()?.collapse(editable, 0);
	onChange.mockClear();
	return {
		editable,
		onChange,
		read: () => handle?.getCanonicalMarkdown(),
		show,
	};
}

function paste(target: Element) {
	const clipboardData = new DataTransfer();
	clipboardData.setData("text/plain", MARKER);
	const event = new ClipboardEvent("paste", {
		bubbles: true,
		cancelable: true,
		clipboardData,
	});
	act(() => {
		target.dispatchEvent(event);
	});
	return event;
}

function compose(target: Element) {
	const start = new CompositionEvent("compositionstart", { bubbles: true });
	const input = new InputEvent("beforeinput", {
		bubbles: true,
		cancelable: true,
		inputType: "insertText",
		data: "漢字",
	});
	act(() => {
		target.dispatchEvent(start);
		target.dispatchEvent(input);
	});
	return input;
}

it.each([
	"rich",
	"raw",
] as const)("keeps paste and composition out of the %s draft while a dialog loads", async (mode) => {
	const page = await mount(mode);
	const reached = vi.fn();
	page.editable.addEventListener("compositionstart", reached);
	await page.show(true);

	const focused = document.activeElement;
	if (!focused) throw new Error("nothing has the focus");
	expect(page.editable.contains(focused)).toBe(false);
	expect(document.getSelection()?.rangeCount).toBe(0);
	for (const target of [focused, page.editable]) {
		expect(paste(target).defaultPrevented).toBe(true);
		expect(compose(target).defaultPrevented).toBe(true);
	}
	expect(reached).not.toHaveBeenCalled();
	expect(page.read()).toBe(TEXT);
	expect(page.onChange).not.toHaveBeenCalled();

	await page.show(false);
	expect(page.editable.contains(document.activeElement)).toBe(true);
	paste(page.editable);
	expect(page.read()).toContain(MARKER);
	expect(page.onChange).toHaveBeenCalled();
});
