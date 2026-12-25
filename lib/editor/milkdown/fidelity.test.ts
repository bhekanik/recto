import type { EditorView } from "prosemirror-view";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { MilkdownEditor, type MilkdownEditorHandle } from ".";

let root: Root | null = null;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	document.body.replaceChildren();
});

async function mount(saved?: string, onChange = vi.fn()) {
	const host = document.body.appendChild(document.createElement("div"));
	const ref = createRef<MilkdownEditorHandle>();
	root = createRoot(host);
	act(() => {
		root?.render(createElement(MilkdownEditor, { ref, onChange }));
	});
	const handle = ref.current;
	if (!handle) throw new Error("no handle");
	await vi.waitFor(() => act(async () => expect(view(handle)).toBeTruthy()));
	if (saved !== undefined) handle.seed(saved, { programmatic: true });
	return { handle, onChange };
}

function view(handle: MilkdownEditorHandle): EditorView {
	const pmView = handle.getPmView();
	if (!pmView) throw new Error("no view");
	return pmView;
}

function paste(handle: MilkdownEditorHandle, html: string) {
	const event = new Event("paste", { bubbles: true, cancelable: true });
	Object.assign(event, {
		clipboardData: {
			items: [],
			getData: (type: string) => (type === "text/html" ? html : ""),
		},
	});
	view(handle).dom.dispatchEvent(event);
}

describe("smart paste in Rich mode", () => {
	it("keeps the formatting of pasted HTML and none of its code", async () => {
		const { handle } = await mount("Edit here.\n");
		paste(
			handle,
			'<h2>Head</h2><p>Some <b>bold</b> <a href="javascript:alert(1)">words</a><img src="x" onerror="alert(1)"></p><ul><li>a</li><li>b</li></ul><script>alert(1)</script>',
		);
		const markdown = handle.getCanonicalMarkdown();
		expect(markdown).toContain("## Head");
		expect(markdown).toContain("**bold**");
		expect(markdown).toContain("- a\n- b\n");
		expect(markdown).not.toMatch(/javascript:|onerror|alert/);
		const { dom } = view(handle);
		expect(dom.querySelector("script, [onerror]")).toBeNull();
		expect(dom.innerHTML).not.toContain("javascript:");
	});
});
