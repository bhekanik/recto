import { getFunctionName } from "convex/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import { createMemoryStorage } from "@/lib/sync/memory-storage";
import { openDocumentIdsFromTree } from "./queries";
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
	"review:getReviewerDocument": {
		title: "Shared",
		markdown: SHARED,
		baseNodeId: "base",
		suggestions: null,
	},
};

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "reviewer" }) }));
vi.mock("convex/react", () => ({
	useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) =>
		args === "skip" ? undefined : answers[getFunctionName(query)],
	useQuery_experimental: (request: {
		query: Parameters<typeof getFunctionName>[0];
		args: unknown;
	}) => {
		const data = answers[getFunctionName(request.query)];
		if (request.args === "skip" || data === undefined) {
			return { status: "pending" };
		}
		return data instanceof Error
			? { status: "error", error: data }
			: { status: "success", data };
	},
	useMutation:
		(mutation: Parameters<typeof getFunctionName>[0]) =>
		async (args: { patch: string }) => {
			if (getFunctionName(mutation) === "review:reviewerAppend")
				appended.push(args);
			return { branchId: "branch" };
		},
}));

const toasts = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/ui/toast", () => ({
	toast: (message: string) => toasts.push(message),
}));

const { WorkspaceProvider, useDocumentSyncFor, useWorkspace } = await import(
	"./workspace-context"
);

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

const answersAtStart = { ...answers };
const wait = (ms: number) =>
	act(() => new Promise((resolve) => setTimeout(resolve, ms)));

async function mountWorkspace() {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("localStorage", createMemoryStorage());
	let context: ReturnType<typeof useWorkspace> | undefined;
	let paneSync: ReturnType<typeof useDocumentSyncFor> = null;
	function Inside() {
		context = useWorkspace();
		paneSync = useDocumentSyncFor(DOC_ID);
		return null;
	}
	const root = createRoot(document.createElement("div"));
	const render = () =>
		act(async () => {
			root.render(
				<WorkspaceProvider enabled>
					<Inside />
				</WorkspaceProvider>,
			);
		});
	await render();
	return {
		render,
		context: () => {
			if (!context) throw new Error("no workspace");
			return context;
		},
		paneSync: () => paneSync,
		openIds: () =>
			context?.workspace
				? openDocumentIdsFromTree(context.workspace.paneTree)
				: [],
		unmount: () => act(() => root.unmount()),
	};
}

afterEach(() => {
	Object.assign(answers, answersAtStart);
	appended.length = 0;
	toasts.length = 0;
	vi.unstubAllGlobals();
});

describe("a reviewer with one document in two panes", () => {
	it("suggests the words of the pane they were typed in", async () => {
		const { context, unmount } = await mountWorkspace();
		const first = paneEditor();
		const second = paneEditor();
		for (const [paneId, editor] of [
			["first", first],
			["second", second],
		] as const) {
			context().registry.registerPane(DOC_ID, {
				paneId,
				mode: "raw",
				richRef: { current: null },
				cmRef: { current: editor as never },
			});
		}
		await wait(120);
		first.text = "Shared text. SUGGESTED\n";
		second.text = SHARED;

		const sync = context().getDocumentSync(DOC_ID);
		act(() => {
			sync?.handleEditorChange({ handle: first });
			sync?.flushHistory();
		});
		expect(appended.map(({ patch }) => patch)).toEqual([
			expect.stringContaining("SUGGESTED"),
		]);
		unmount();
	});
});

describe("a commenter who becomes a suggester", () => {
	it("gets their open suggestions back and can add to them", async () => {
		answers["review:documentShareState"] = { role: "commenter", shared: true };
		const { context, render, unmount } = await mountWorkspace();
		const editor = paneEditor();
		context().registry.acquire(DOC_ID);
		context().registry.registerPane(DOC_ID, {
			paneId: "second",
			mode: "raw",
			richRef: { current: null },
			cmRef: { current: editor as never },
		});
		await vi.waitFor(() => expect(editor.text).toBe(SHARED));

		const earlier = "Shared text. EARLIER\n";
		answers["review:documentShareState"] = { role: "suggester", shared: true };
		answers["review:getReviewerDocument"] = {
			title: "Shared",
			markdown: SHARED,
			baseNodeId: "base",
			suggestions: {
				markdown: earlier,
				baseNodeId: "earlier",
				baseMarkdown: earlier,
			},
		};
		await render();
		await vi.waitFor(() => expect(editor.text).toBe(earlier));

		editor.text = "Shared text. EARLIER LATER\n";
		act(() => {
			context().getDocumentSync(DOC_ID)?.handleEditorChange({ handle: editor });
			context().getDocumentSync(DOC_ID)?.flushHistory();
		});
		expect(appended).toEqual([
			expect.objectContaining({
				parentNodeId: "earlier",
				patch: expect.stringContaining("LATER"),
			}),
		]);
		unmount();
	});

	it("keeps the text on screen when they were a suggester before", async () => {
		const { context, paneSync, render, unmount } = await mountWorkspace();
		const editor = paneEditor();
		context().registry.acquire(DOC_ID);
		context().registry.registerPane(DOC_ID, {
			paneId: "second",
			mode: "raw",
			richRef: { current: null },
			cmRef: { current: editor as never },
		});
		await vi.waitFor(() => expect(editor.text).toBe(SHARED));
		editor.text = "Shared text. UNSENT\n";
		for (const [role, sent] of [
			["commenter", 0],
			["suggester", 1],
		] as const) {
			answers["review:documentShareState"] = { role, shared: true };
			await render();
			await wait(120);
			expect(editor.text).toContain("UNSENT");
			act(() => {
				const sync = paneSync();
				sync?.handleEditorChange({ handle: editor });
				sync?.flushHistory();
			});
			expect(appended).toHaveLength(sent);
		}
		unmount();
	});
});

describe("a draft whose share ends", () => {
	const endShare = () =>
		Object.assign(answers, {
			"review:listSharedWithMe": [],
			"review:documentShareState": null,
			"review:getReviewerDocument": null,
		});

	it("stays open with the reviewer's text when it was on screen", async () => {
		const { render, context, openIds, unmount } = await mountWorkspace();
		const editor = paneEditor();
		context().registry.registerPane(DOC_ID, {
			paneId: "second",
			mode: "raw",
			richRef: { current: null },
			cmRef: { current: editor as never },
		});
		await wait(120);
		editor.text = "Shared text. Mine.\n";
		act(() => {
			context().getDocumentSync(DOC_ID)?.handleEditorChange({ handle: editor });
			context().getDocumentSync(DOC_ID)?.flushHistory();
		});
		endShare();
		await render();
		await wait(20);

		expect(openIds()).toEqual([DOC_ID]);
		expect(context().getDocumentSync(DOC_ID)).toMatchObject({
			markdown: "Shared text. Mine.\n",
			share: { title: "Shared", hasEnded: true },
		});
		expect(editor.text).toBe("Shared text. Mine.\n");
		expect(toasts).toEqual([]);
		unmount();
	});

	it("closes, and says so, when its text had not loaded", async () => {
		answers["review:getReviewerDocument"] = undefined;
		const { render, openIds, unmount } = await mountWorkspace();
		expect(openIds()).toEqual([DOC_ID]);
		endShare();
		await render();
		expect(openIds()).toEqual([]);
		expect(toasts).toEqual(['"Shared" is no longer shared with you.']);
		unmount();
	});

	it("offers to try again when the draft can't be read, instead of failing the page", async () => {
		answers["review:getReviewerDocument"] = new Error("Server Error");
		const { render, context, unmount } = await mountWorkspace();
		const failed = context().getDocumentSync(DOC_ID);
		expect(failed?.markdown).toBeNull();
		Object.assign(answers, answersAtStart);
		await act(async () => failed?.retryOpen?.());
		await render();
		expect(context().getDocumentSync(DOC_ID)).toMatchObject({
			markdown: SHARED,
			retryOpen: null,
		});
		unmount();
	});
});

describe("a shared draft that is still loading", () => {
	it("is not shown as an empty draft", async () => {
		const loaded = answers["review:getReviewerDocument"];
		answers["review:getReviewerDocument"] = undefined;
		const { paneSync, render, unmount } = await mountWorkspace();
		expect(paneSync()).toMatchObject({ markdown: null, retryOpen: null });

		answers["review:getReviewerDocument"] = loaded;
		await render();
		expect(paneSync()?.markdown).toBe(SHARED);
		unmount();
	});
});
