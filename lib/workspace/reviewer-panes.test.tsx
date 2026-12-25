import { getFunctionName } from "convex/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import { createMemoryStorage } from "@/lib/sync/memory-storage";
import type { PaneLeaf } from "./types";

const DOC_ID = "shared" as Id<"documents">;
const SHARED = "Shared text.\n";
const appended = vi.hoisted(() => [] as { patch: string }[]);

function pane(paneId: string): PaneLeaf {
	return {
		type: "pane",
		paneId,
		documentId: DOC_ID,
		mode: "raw",
		viewState: { selection: null, scrollTop: 0 },
	};
}

const savedWorkspace = {
	json: JSON.stringify({
		paneTree: JSON.stringify({
			type: "split",
			splitId: "split",
			direction: "horizontal",
			sizes: [50, 50],
			children: [pane("first"), pane("second")],
		}),
		activePaneId: "second",
		perPaneViewState: "{}",
	}),
};
const answers: Record<string, unknown> = {
	"workspaces:getForDevice": savedWorkspace,
	"workspaces:get": null,
	"documents:list": [],
	"review:listSharedWithMe": [{ _id: DOC_ID, title: "Shared" }],
	"review:documentShareState": { role: "suggester", shared: true },
	"review:getReviewerDocument": { markdown: SHARED, baseNodeId: "base" },
};

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "reviewer" }) }));
vi.mock("convex/react", () => ({
	useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) =>
		args === "skip" ? undefined : answers[getFunctionName(query)],
	useMutation:
		(mutation: Parameters<typeof getFunctionName>[0]) =>
		async (args: { patch: string }) => {
			if (getFunctionName(mutation) === "review:reviewerAppend")
				appended.push(args);
			return { branchId: "branch" };
		},
}));

const { WorkspaceProvider, useWorkspace } = await import("./workspace-context");

function paneEditor() {
	const editor = {
		text: "",
		seed: (markdown: string) => {
			editor.text = markdown;
		},
		getCanonicalMarkdown: () => editor.text,
		exportCaret: () => ({ offset: 0, anchor: 0, head: 0 }),
	};
	return editor as typeof editor & EditorHandle;
}

describe("a reviewer with one document in two panes", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("suggests the words of the pane they were typed in", async () => {
		vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
		vi.stubGlobal("localStorage", createMemoryStorage());
		let context: ReturnType<typeof useWorkspace> | undefined;
		function Inside() {
			context = useWorkspace();
			return null;
		}
		const root = createRoot(document.createElement("div"));
		await act(async () => {
			root.render(
				<WorkspaceProvider enabled>
					<Inside />
				</WorkspaceProvider>,
			);
		});
		const first = paneEditor();
		const second = paneEditor();
		for (const [paneId, editor] of [
			["first", first],
			["second", second],
		] as const) {
			context?.registry.registerPane(DOC_ID, {
				paneId,
				mode: "raw",
				richRef: { current: null },
				cmRef: { current: editor as never },
			});
		}
		await act(() => new Promise((resolve) => setTimeout(resolve, 120)));
		first.text = "Shared text. SUGGESTED\n";
		second.text = SHARED;

		const sync = context?.getDocumentSync(DOC_ID);
		act(() => {
			sync?.handleEditorChange({ handle: first });
			sync?.flushHistory();
		});
		expect(appended.map(({ patch }) => patch)).toEqual([
			expect.stringContaining("SUGGESTED"),
		]);
		act(() => root.unmount());
	});
});
