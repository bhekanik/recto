import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { createPreviewHandle, type EditorHandle } from "@/lib/editor/handle";

let answer: () => void = () => {};
let refuse: () => void = () => {};
const send = vi.fn(
	(_node: { patch: string }) =>
		new Promise<null>((resolve, reject) => {
			answer = () => resolve(null);
			refuse = () => reject(new Error("no answer"));
		}),
);
vi.mock("convex/react", () => ({ useMutation: () => send }));

const { useReviewerHistory } = await import("./use-reviewer-history");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function setup() {
	let text = "";
	const handle: EditorHandle = {
		...createPreviewHandle(() => text),
		seed: (markdown) => {
			text = markdown;
		},
	};
	let latest: ReturnType<typeof useReviewerHistory> | null = null;
	const Reviewer = () => {
		latest = useReviewerHistory({
			documentId: "doc" as Id<"documents">,
			reviewerUserId: "reviewer",
			getEditorHandle: () => handle,
			seedMarkdown: "Quiet.",
			baseNodeId: "base",
			baseMarkdown: "Quiet.",
			enabled: true,
			canSuggest: true,
		});
		return null;
	};
	const root = createRoot(document.createElement("div"));
	act(() => root.render(createElement(Reviewer)));
	const history = () => {
		if (!latest) throw new Error("hook did not render");
		return latest;
	};
	return {
		history,
		text: () => text,
		type: (next: string) => {
			text = next;
			act(() => history().recordChange());
		},
		closeTab: () => {
			const closing = new Event("beforeunload", { cancelable: true });
			act(() => void window.dispatchEvent(closing));
			return closing.defaultPrevented ? "warned" : "closed";
		},
		unmount: () => act(() => root.unmount()),
	};
}

it("undoes one change when undo comes straight after typing", () => {
	const { history, type, text, unmount } = setup();
	type("Quiet. One.");
	act(() => history().flush());
	type("Quiet. One. Two.");
	act(() => history().undo());
	expect(text()).toBe("Quiet. One.");
	unmount();
});

it("counts typed text as unsaved, and warns before the tab closes, until the server has it", async () => {
	const { history, type, closeTab, unmount } = setup();
	expect(history().hasPendingWrites).toBe(false);
	expect(closeTab()).toBe("closed");

	send.mockClear();
	type("Quiet. One.");
	expect(send).not.toHaveBeenCalled();
	expect(history().hasPendingWrites).toBe(true);
	expect(closeTab()).toBe("warned");
	expect(send).toHaveBeenCalledTimes(1);

	await act(async () => answer());
	expect(history().hasPendingWrites).toBe(false);
	expect(closeTab()).toBe("closed");
	unmount();
});

it("sends nothing when undo takes back a change that was not sent yet", async () => {
	const { history, type, text, unmount } = setup();
	send.mockClear();
	type("Quiet. Typo.");
	await act(async () => history().undo());
	expect(text()).toBe("Quiet.");
	expect(send).not.toHaveBeenCalled();
	expect(history().hasPendingWrites).toBe(false);
	unmount();
});

it("tries again with the text on screen, and takes the failure away at once", async () => {
	const { history, type, unmount } = setup();
	send.mockClear();
	type("Quiet. One.");
	act(() => history().flush());
	await act(async () => refuse());
	expect(history().blockedWrite).not.toBeNull();

	type("Quiet. Two.");
	act(() => history().retryBlockedWrite());
	expect(send.mock.lastCall?.[0].patch).toContain("Two");
	expect(history().blockedWrite).toBeNull();
	unmount();
});

it("stores the words typed right after an undo", async () => {
	const { history, type, unmount } = setup();
	type("Quiet. One.");
	act(() => history().flush());
	await act(async () => answer());
	act(() => history().undo());
	await act(async () => answer());

	send.mockClear();
	type("Quiet. Two.");
	expect(history().hasPendingWrites).toBe(true);
	act(() => history().flush());
	expect(send.mock.lastCall?.[0].patch).toContain("Two");
	unmount();
});
