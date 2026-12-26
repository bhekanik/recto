import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";

vi.mock("convex/react", () => ({ useMutation: () => async () => null }));

const { useReviewerHistory } = await import("./use-reviewer-history");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("undoes one change when undo comes straight after typing", () => {
	let text = "";
	const handle = {
		getCanonicalMarkdown: () => text,
		exportCaret: () => ({ offset: 0, anchor: 0, head: 0 }),
		importCaret: () => {},
		seed: (markdown: string) => {
			text = markdown;
		},
	} as unknown as EditorHandle;
	let history: ReturnType<typeof useReviewerHistory> | null = null;
	const Reviewer = () => {
		history = useReviewerHistory({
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
	const type = (next: string) => {
		text = next;
		act(() => history?.recordChange());
	};
	act(() => root.render(createElement(Reviewer)));

	type("Quiet. One.");
	act(() => history?.flush());
	type("Quiet. One. Two.");
	act(() => history?.undo());
	expect(text).toBe("Quiet. One.");

	act(() => root.unmount());
});
