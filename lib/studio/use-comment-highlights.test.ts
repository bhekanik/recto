import { Schema } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import { EditorView } from "@milkdown/prose/view";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import type { Mode } from "@/lib/modes/types";
import { createAnchor } from "@/lib/review/anchor";
import {
	commentPlugin,
	setCommentMeta,
} from "@/lib/review/comment-decorations-pm";
import {
	SET_COMMENTS_EVENT,
	type SetCommentsDetail,
} from "@/lib/review/summon";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";

const review = vi.hoisted(() => ({ comments: [] as unknown[] }));
vi.mock("@/lib/review/use-access-query", () => ({
	useAccessQuery: () => ({ data: review.comments, error: null }),
}));

const { useCommentHighlights } = await import("./use-comment-highlights");

let text = "";
let isTyping = false;
let pushed: SetCommentsDetail[] = [];
let root: Root;
let rich: EditorView | undefined;
const schema = new Schema({
	nodes: {
		doc: { content: "paragraph+" },
		paragraph: { content: "text*", toDOM: () => ["p", 0] },
		text: {},
	},
});
const read = vi.fn(() => text);
const handle = { hasUnreportedEdit: () => isTyping } as unknown as EditorHandle;
const registry = {
	getPrimaryHandle: () => handle,
} as unknown as DocumentModelRegistry;
const openComments = () => {};
const onPush = (event: Event) =>
	void pushed.push((event as CustomEvent<SetCommentsDetail>).detail);

function commentOn(quote: string, from = text.indexOf(quote), id = quote) {
	const anchor = createAnchor(text, from, from + quote.length);
	return { _id: id, resolved: false, anchor };
}

function Host(props: { synced: string; pane: string; mode: Mode }) {
	useCommentHighlights({
		activeDocId: "draft" as Id<"documents">,
		workspace: { activePaneId: props.pane } as WorkspaceState,
		registry,
		activeMode: props.mode,
		canComment: true,
		getActiveMarkdown: read,
		syncedMarkdown: props.synced,
		openComments,
	});
	return null;
}

async function render(markdown: string, pane = "left", mode: Mode = "rich") {
	text = markdown;
	await act(async () =>
		root.render(createElement(Host, { synced: markdown, pane, mode })),
	);
}

async function show(markdown: string, pane = "left", mode: Mode = "rich") {
	await render(markdown, pane, mode);
	await act(async () => vi.advanceTimersByTimeAsync(300));
}

function showRich(...paragraphs: string[]) {
	const doc = schema.node(
		"doc",
		null,
		paragraphs.map((paragraph) =>
			schema.node("paragraph", null, schema.text(paragraph)),
		),
	);
	rich = new EditorView(document.createElement("div"), {
		state: EditorState.create({ doc, plugins: [commentPlugin()] }),
	});
	return rich;
}

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	vi.useFakeTimers();
	read.mockClear();
	pushed = [];
	isTyping = false;
	review.comments = [];
	root = createRoot(document.createElement("div"));
	window.addEventListener(SET_COMMENTS_EVENT, onPush);
});

afterEach(() => {
	act(() => root.unmount());
	rich?.destroy();
	rich = undefined;
	window.removeEventListener(SET_COMMENTS_EVENT, onPush);
	vi.useRealTimers();
});

it("clears a draft with no comments once, and does not read it on each edit", async () => {
	await show("One.\n");
	await show("One. Two.\n");
	await show("One. Two. Three.\n");
	expect(pushed).toEqual([{ cm: [], pm: [] }]);
	expect(read).not.toHaveBeenCalled();
});

it("refreshes the focused pane with the same text and comment query result", async () => {
	const markdown = "One.\n";
	await show(markdown);
	review.comments = [commentOn("One")];
	await show(markdown, "right");
	const highlighted = pushed.at(-1);
	expect(highlighted?.pm).toHaveLength(1);

	await render(markdown, "left");
	expect(pushed).toHaveLength(3);
	expect(pushed.at(-1)).toEqual(highlighted);

	review.comments = [];
	await show(markdown, "left");
	await render(markdown, "right");
	expect(pushed).toHaveLength(5);
	expect(pushed.slice(-2)).toEqual([
		{ cm: [], pm: [] },
		{ cm: [], pm: [] },
	]);
});

it("refreshes the highlights when the focused pane changes modes", async () => {
	await show("One.\n");
	review.comments = [commentOn("One")];
	await show(text, "left", "raw");
	await render(text, "left", "rich");
	expect(pushed).toHaveLength(3);
	expect(pushed[1]?.cm).toMatchObject([{ commentId: "One", from: 0, to: 3 }]);
	expect(pushed[1]?.pm).toEqual([]);
	expect(pushed[2]?.cm).toEqual(pushed[1]?.cm);
	expect(pushed[2]?.pm).toMatchObject([
		{ commentId: "One", quote: "One", occurrence: 0, matchCount: 1 },
	]);
});

it("highlights the current passage in Rich after an edit inside the quote", async () => {
	await show("I prefer my green bicycle today.\n");
	const comment = commentOn("green bicycle");
	review.comments = [comment];
	await show(text);
	const view = showRich("I prefer my greener bicycle today.");
	await show("I prefer my greener bicycle today.\n");

	const latest = pushed.at(-1);
	view.dispatch(view.state.tr.setMeta(setCommentMeta, latest?.pm));
	expect(latest?.cm).toMatchObject([{ from: 12, to: 27 }]);
	expect(latest?.pm).toMatchObject([{ quote: "greener bicycle" }]);
	expect(view.dom.querySelector(".recto-comment-mark")?.textContent).toBe(
		"greener bicycle",
	);
	expect(comment.anchor.quote).toBe("green bicycle");
});

it("marks each anchored copy of a repeated phrase in Rich", async () => {
	await show(
		"[Link](<https://example.com/green bicycle>)\n\nFirst green bicycle.\n\nSecond green bicycle.\n\nThird green bicycle.\n",
	);
	const quote = "green bicycle";
	const second = text.indexOf("Second ") + "Second ".length;
	const third = text.lastIndexOf(quote);
	review.comments = [
		commentOn(quote, third, "third"),
		commentOn(quote, second, "second"),
	];
	await show(text);

	const view = showRich(
		"Link",
		"First green bicycle.",
		"Second green bicycle.",
		"Third green bicycle.",
	);
	view.dispatch(view.state.tr.setMeta(setCommentMeta, pushed.at(-1)?.pm));
	expect(
		Array.from(view.dom.children, (paragraph) =>
			Array.from(paragraph.querySelectorAll("[data-comment-id]"), (mark) => [
				mark.getAttribute("data-comment-id"),
				mark.textContent,
			]).sort(),
		),
	).toEqual([[], [], [["second", quote]], [["third", quote]]]);
});

it("waits for a pause in the typing before it reads a draft with comments", async () => {
	text = "One. Two.\n";
	review.comments = [commentOn("Two")];
	isTyping = true;
	await show(text);
	await act(async () => vi.advanceTimersByTimeAsync(1_000));
	expect(read).not.toHaveBeenCalled();
	text = "One more. Two.\n";
	isTyping = false;
	await act(async () => vi.advanceTimersByTimeAsync(300));
	expect(read).toHaveBeenCalledOnce();
	expect(pushed.at(-1)?.cm).toMatchObject([{ from: 10, to: 13 }]);
});
