import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import { createAnchor } from "@/lib/review/anchor";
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
const read = vi.fn(() => text);
const handle = { hasUnreportedEdit: () => isTyping } as unknown as EditorHandle;
const registry = {
	getPrimaryHandle: () => handle,
} as unknown as DocumentModelRegistry;
const openComments = () => {};
const onPush = (event: Event) =>
	void pushed.push((event as CustomEvent<SetCommentsDetail>).detail);

function commentOn(quote: string) {
	const from = text.indexOf(quote);
	const anchor = createAnchor(text, from, from + quote.length);
	return { _id: quote, resolved: false, anchor };
}

function Host(props: { synced: string; pane: string }) {
	useCommentHighlights({
		activeDocId: "draft" as Id<"documents">,
		workspace: { activePaneId: props.pane } as WorkspaceState,
		registry,
		activeMode: "rich",
		canComment: true,
		getActiveMarkdown: read,
		syncedMarkdown: props.synced,
		openComments,
	});
	return null;
}

async function show(markdown: string, pane = "left") {
	text = markdown;
	await act(async () =>
		root.render(createElement(Host, { synced: markdown, pane })),
	);
	await act(async () => vi.advanceTimersByTimeAsync(300));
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

it("clears each pane that comes to the front, and a draft that lost its last comment", async () => {
	await show("One.\n");
	await show("Another draft.\n", "right");
	expect(pushed).toHaveLength(2);
	text = "One.\n";
	review.comments = [commentOn("One")];
	await show("One.\n", "right");
	expect(pushed.at(-1)?.pm).toHaveLength(1);
	review.comments = [];
	await show("One.\n", "right");
	expect(pushed.at(-1)).toEqual({ cm: [], pm: [] });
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
