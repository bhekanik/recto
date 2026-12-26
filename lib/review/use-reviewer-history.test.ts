import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { createPreviewHandle, type EditorHandle } from "@/lib/editor/handle";

let answer: () => void = () => {};
const send = vi.fn(
	(_node: { patch: string }) =>
		new Promise<null>((resolve) => {
			answer = () => resolve(null);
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
