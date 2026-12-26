import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import { MilkdownEditor, type MilkdownEditorHandle } from ".";

const read = vi.hoisted(() => ({ characters: 0 }));

vi.mock("@/lib/markdown/parse", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/lib/markdown/parse")>();
	return {
		...original,
		readTree(markdown: string) {
			if (!original.knownTree(markdown)) read.characters += markdown.length;
			return original.readTree(markdown);
		},
	};
});

let root: Root | null = null;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
	act(() => root?.unmount());
	document.body.replaceChildren();
});

it.each([
	["bullets", "\n", () => "-"],
	["bullets with blank lines between them", "\n\n", () => "-"],
	["numbers", "\n", (item: number) => `${item + 3}.`],
	["stars", "\n", () => "*"],
])("finds the caret and the selection in a long list with %s without a read of the whole list", async (_, gap, markerOf) => {
	const markdown = `${Array.from(
		{ length: 200 },
		(_, item) => `${markerOf(item)} The old **river** and item ${item}.`,
	).join(gap)}\n`;
	const ref = createRef<MilkdownEditorHandle>();
	root = createRoot(document.body.appendChild(document.createElement("div")));
	act(() => root?.render(createElement(MilkdownEditor, { ref })));
	await vi.waitFor(() =>
		act(async () => expect(ref.current?.getPmView()).toBeTruthy()),
	);
	const handle = ref.current;
	const from = markdown.indexOf("item 150");
	const to = from + "item".length;
	act(() => handle?.seed(markdown, { programmatic: true }));
	expect(handle?.getCanonicalMarkdown()).toBe(markdown);
	read.characters = 0;

	act(() => handle?.importMarkdownCaret?.(markdown, from));
	expect(handle?.getMarkdownCaret?.()).toBe(from);
	act(() => handle?.showRange?.(from, to));
	expect(handle?.getMarkdownSelection?.()).toEqual({ from, to });
	expect(read.characters).toBeLessThan(markdown.length / 4);
});

it("finds the caret behind extra spaces after a bullet", async () => {
	const markdown = "-  one\n-  two\n-  three\n";
	const ref = createRef<MilkdownEditorHandle>();
	root = createRoot(document.body.appendChild(document.createElement("div")));
	act(() => root?.render(createElement(MilkdownEditor, { ref })));
	await vi.waitFor(() =>
		act(async () => expect(ref.current?.getPmView()).toBeTruthy()),
	);
	act(() => ref.current?.seed(markdown, { programmatic: true }));
	for (const word of ["one", "two", "three"]) {
		const view = ref.current?.getPmView();
		let at = 0;
		view?.state.doc.descendants((node, pos) => {
			if (node.text === word) at = pos;
		});
		act(() => ref.current?.importCaret({ offset: at, anchor: at, head: at }));
		expect(ref.current?.getMarkdownCaret?.()).toBe(markdown.indexOf(word));
	}
});
