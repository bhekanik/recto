import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { createPreviewHandle } from "@/lib/editor/handle";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";

import { useFlags } from "./use-flags";
import { useOutline } from "./use-outline";

const documentId = "doc" as Id<"documents">;
const workspace = { activePaneId: "pane" } as WorkspaceState;

type ListProps = {
	registry: DocumentModelRegistry;
	syncedMarkdown: string;
	isShown: boolean;
	onPaint: (list: string[]) => void;
};

function Outline({ onPaint, ...props }: ListProps) {
	const { outline } = useOutline({
		activeDocId: documentId,
		workspace,
		...props,
	});
	useLayoutEffect(() => onPaint(outline.map(({ text }) => text)));
	return null;
}

function Flags({ onPaint, ...props }: ListProps) {
	const { flags } = useFlags({ activeDocId: documentId, workspace, ...props });
	useLayoutEffect(() => onPaint(flags.map(({ note }) => note)));
	return null;
}

describe("a list drawn from the live text", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		{ name: "outline", List: Outline, write: (text: string) => `# ${text}\n` },
		{
			name: "flags",
			List: Flags,
			write: (text: string) => `Words <!--flag: ${text}-->\n`,
		},
	])("$name: is not read while hidden, is current when it opens, then waits for a pause", async ({
		List,
		write,
	}) => {
		let newest = "Newest";
		let isTyping = false;
		const getCanonicalMarkdown = vi.fn(() => write(newest));
		const registry = new DocumentModelRegistry();
		vi.spyOn(registry, "getPrimaryHandle").mockReturnValue({
			...createPreviewHandle(getCanonicalMarkdown),
			hasUnreportedEdit: () => isTyping,
		});
		let shown: string[] = [];
		const root = createRoot(document.createElement("div"));
		const render = (isShown: boolean, syncedMarkdown: string) =>
			root.render(
				createElement(List, {
					registry,
					syncedMarkdown,
					isShown,
					onPaint: (list) => {
						shown = list;
					},
				}),
			);

		await act(async () => render(false, write("Old")));
		await act(async () => render(false, write("Older")));
		await act(() => vi.advanceTimersByTimeAsync(1000));
		expect(getCanonicalMarkdown).not.toHaveBeenCalled();

		act(() => render(true, write("Older")));
		expect(shown).toEqual(["Newest"]);

		newest = "Typed since";
		isTyping = true;
		await act(async () => render(true, write("Saved")));
		await act(() => vi.advanceTimersByTimeAsync(300));
		expect(shown).toEqual(["Newest"]);
		isTyping = false;
		await act(() => vi.advanceTimersByTimeAsync(250));
		expect(shown).toEqual(["Typed since"]);
		act(() => root.unmount());
	});
});
