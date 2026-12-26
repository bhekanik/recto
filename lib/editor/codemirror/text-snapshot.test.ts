import { act, createElement, createRef, StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

const normalizeMarkdown = vi.hoisted(() => vi.fn());
vi.mock("@/lib/markdown", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/markdown")>();
	normalizeMarkdown.mockImplementation(actual.normalizeMarkdown);
	return { ...actual, normalizeMarkdown };
});

const { CodeMirrorEditor } = await import("./editor");
type Handle = import("./editor").CodeMirrorEditorHandle;

beforeEach(() => {
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
});

it("serializes a document version once, and always the current one", async () => {
	const ref = createRef<Handle>();
	const root = createRoot(document.createElement("div"));
	await act(async () => {
		root.render(createElement(CodeMirrorEditor, { ref, vimEnabled: false }));
	});
	const handle = ref.current;
	const view = handle?.getCmView();
	if (!handle || !view) throw new Error("editor is not ready");
	handle.seed("One.\n", { programmatic: true });
	normalizeMarkdown.mockClear();

	const type = (text: string) =>
		view.dispatch({ changes: { from: view.state.doc.length, insert: text } });
	type("*  Two");
	const canonical = "One.\n\n- Two\n";
	expect(handle.getCanonicalMarkdown()).toBe(canonical);
	expect(handle.getCanonicalMarkdown()).toBe(canonical);
	expect(normalizeMarkdown).toHaveBeenCalledTimes(1);
	expect(handle.getTextSnapshot?.().typed).toBe("One.\n*  Two");

	type(" three");
	expect(handle.getCanonicalMarkdown()).toBe("One.\n\n- Two three\n");
	act(() => root.unmount());
});

it("keeps its text when React rebuilds it straight after the first seed", async () => {
	const ref = createRef<Handle>();
	const root = createRoot(document.createElement("div"));
	function Pane({ isLoaded }: { isLoaded: boolean }) {
		useEffect(() => {
			if (isLoaded) ref.current?.seed("One.\n", { programmatic: true });
		}, [isLoaded]);
		return isLoaded
			? createElement(CodeMirrorEditor, { ref, vimEnabled: false })
			: null;
	}
	const show = (isLoaded: boolean) =>
		act(async () =>
			root.render(
				createElement(StrictMode, null, createElement(Pane, { isLoaded })),
			),
		);
	await show(false);
	await show(true);
	expect(ref.current?.getCanonicalMarkdown()).toBe("One.\n");
	act(() => root.unmount());
});
