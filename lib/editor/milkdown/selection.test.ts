import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { useCommentHighlights } from "@/lib/studio/use-comment-highlights";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";
import { MilkdownEditor, type MilkdownEditorHandle } from ".";

vi.mock("@/lib/review/use-access-query", () => ({ useAccessQuery: () => [] }));

let root: Root | null = null;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	document.body.replaceChildren();
});

async function open() {
	const ref = createRef<MilkdownEditorHandle>();
	root = createRoot(document.body.appendChild(document.createElement("div")));
	act(() => root?.render(createElement(MilkdownEditor, { ref })));
	await vi.waitFor(() =>
		act(async () => expect(ref.current?.getPmView()).toBeTruthy()),
	);
	const handle = ref.current;
	const view = handle?.getPmView();
	if (!handle || !view) throw new Error("The editor is not open");
	const show = (markdown: string) =>
		act(() => handle.seed(markdown, { programmatic: true }));
	const placeOf = (character: string) => {
		let place = -1;
		view.state.doc.descendants(({ text = "" }, at) => {
			if (text.includes(character)) place = at + text.indexOf(character);
		});
		expect(place).toBeGreaterThan(0);
		return place;
	};
	return { handle, show, placeOf };
}

const MARKED = [
	["a list item", "- one ⟦two⟧\n- two\n"],
	["a later list item", "- one two\n- ⟦two⟧\n"],
	["words over two list items", "- one ⟦two\n- three⟧ four\n"],
	["a quote", "> one ⟦two⟧\n\n> two\n"],
	["a heading", "# First ⟦Title⟧\n\n# Title\n"],
	["part of a link", "[s⟦ame⟧](https://x.example) [ame](https://x.example)\n"],
	["a whole link", "Go ⟦[home](https://x.example)⟧ now.\n"],
	[
		"part of a reference link",
		"A [ref ⟦link⟧][id].\n\n[id]: https://x.example\n",
	],
	[
		"a whole reference link",
		"A ⟦[ref link][id]⟧.\n\n[id]: https://x.example\n",
	],
	["a table cell", "| a | b |\n| - | - |\n| one two | ⟦two⟧ |\n"],
	[
		"words over two table cells",
		"| a | b |\n| - | - |\n| one ⟦two | th⟧ree |\n",
	],
	["code", "```js\njs two\n⟦two⟧\n```\n"],
	["inline code", "The `max_⟦retry⟧_count` and retry.\n"],
	["part of a bold word", "First sis here. **the⟦sis⟧** end.\n"],
	["a whole bold word", "First bold here. ⟦**bold**⟧ end.\n"],
	["a mark that starts inside", "One ⟦two **three⟧ four** five.\n"],
	["a mark that ends inside", "One **two ⟦three** four⟧ five.\n"],
	["marks that start and end inside", "One ⟦**two** and _three_⟧ five.\n"],
	["escaped letters", "Set max⟦\\_retry⟧\\_count and retry.\n"],
	["an image", "A ⟦![cat](https://x.example/cat.png)⟧ b.\n"],
	["repeated words", "the cat and ⟦the cat⟧ and the cat\n"],
	["repeated paragraphs", "Same.\n\n⟦Same.⟧\n\nSame.\n"],
	["text after an entity", "R&amp;D ⟦and⟧ and.\n"],
	[
		"words that end in a heading with a line under it",
		"One ⟦two\n\nThree⟧ four\n===\n",
	],
] as const;

it.each(
	MARKED.flatMap(([name, marked]) => [
		[name, marked, "forwards"] as const,
		[name, marked, "backwards"] as const,
	]),
)("gives the range of %s in %j selected %s", async (_, marked, direction) => {
	const { handle, show, placeOf } = await open();
	show(marked);
	const start = placeOf("⟦");
	const end = placeOf("⟧") - 1;
	show(marked.replace(/[⟦⟧]/g, ""));
	const [anchor, head] = direction === "forwards" ? [start, end] : [end, start];
	act(() => handle.importCaret({ offset: head, anchor, head }));
	expect(handle.getMarkdownSelection?.()).toEqual({
		from: marked.indexOf("⟦"),
		to: marked.indexOf("⟧") - 1,
	});
});

it.each([
	["keeps the indentation of code", "```\na\n  b\n```\n", "  b", "  b"],
	["leaves out the spaces around words", "One two three.\n", " two ", "two"],
])("%s", async (_, markdown, words, selected) => {
	const { handle, show, placeOf } = await open();
	show(markdown);
	const from = placeOf(words);
	act(() =>
		handle.importCaret({
			offset: from,
			anchor: from,
			head: from + words.length,
		}),
	);
	const range = handle.getMarkdownSelection?.();
	expect(range ? markdown.slice(range.from, range.to) : null).toBe(selected);
});

it("comments on part of a bold word, not on the same letters elsewhere", async () => {
	const markdown = `First sis here. ${"filler ".repeat(40)}**thesis** end.\n`;
	const { handle, show, placeOf } = await open();
	show(markdown);
	const from = placeOf("thesis") + "the".length;
	act(() => handle.importCaret({ offset: from, anchor: from, head: from + 3 }));
	let comments: ReturnType<typeof useCommentHighlights> | undefined;
	function Host() {
		comments = useCommentHighlights({
			activeDocId: "draft" as Id<"documents">,
			workspace: { activePaneId: "pane" } as WorkspaceState,
			registry: {
				getPrimaryHandle: () => handle,
			} as unknown as DocumentModelRegistry,
			activeMode: "rich",
			canComment: true,
			getActiveMarkdown: () => markdown,
			syncedMarkdown: markdown,
			openComments: () => {},
		});
		return null;
	}
	const panel = createRoot(document.createElement("div"));
	act(() => panel.render(createElement(Host)));
	act(() => comments?.summonAddComment());
	expect(comments?.commentDraft?.anchor).toMatchObject({
		quote: "sis",
		offsetHint: markdown.indexOf("sis** end"),
	});
	act(() => panel.unmount());
});
