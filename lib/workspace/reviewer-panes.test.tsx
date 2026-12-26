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
const reviewer = vi.hoisted(() => ({
	userId: "reviewer",
	canSave: true,
	answer: null as Promise<void> | null,
}));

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

vi.mock("@clerk/nextjs", () => ({
	useAuth: () => ({ userId: reviewer.userId }),
}));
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
			if (getFunctionName(mutation) === "review:reviewerAppend") {
				if (reviewer.answer) await reviewer.answer;
				if (!reviewer.canSave) throw new Error("no answer");
				appended.push(args);
			}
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

function storageItems(storage: Storage): [string, string | null][] {
	return Array.from({ length: storage.length }, (_, index) => {
		const key = storage.key(index) ?? "";
		return [key, storage.getItem(key)];
	});
}

const answersAtStart = { ...answers };
const wait = (ms: number) =>
	act(() => new Promise((resolve) => setTimeout(resolve, ms)));

async function mountWorkspace(storage = createMemoryStorage()) {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("localStorage", storage);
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
	Object.assign(reviewer, {
		userId: "reviewer",
		canSave: true,
		answer: null,
	});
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

describe("suggestions that could not be saved", () => {
	const UNSENT = "Shared text. Unsent.\n";

	async function openShared(storage: Storage) {
		const workspace = await mountWorkspace(storage);
		const editor = paneEditor();
		workspace.context().registry.acquire(DOC_ID);
		workspace.context().registry.registerPane(DOC_ID, {
			paneId: "second",
			mode: "raw",
			richRef: { current: null },
			cmRef: { current: editor as never },
		});
		await vi.waitFor(() => expect(editor.text).not.toBe(""));
		const type = (text: string) => {
			editor.text = text;
			act(() => workspace.paneSync()?.handleEditorChange({ handle: editor }));
		};
		return { ...workspace, editor, type };
	}

	function closeTab() {
		const closing = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(closing);
		return closing.defaultPrevented ? "warned" : "closed";
	}

	it("come back for the same account only, and reach the server", async () => {
		const storage = createMemoryStorage();
		reviewer.canSave = false;
		const first = await openShared(storage);
		first.type(UNSENT);
		first.unmount();
		await wait(20);
		expect(closeTab()).toBe("closed");

		reviewer.canSave = true;
		reviewer.userId = "someone-else";
		const other = await openShared(storage);
		expect(other.editor.text).toBe(SHARED);
		other.unmount();

		reviewer.userId = "reviewer";
		const second = await openShared(storage);
		expect(second.editor.text).toBe(UNSENT);
		await vi.waitFor(() =>
			expect(second.paneSync()?.hasPendingWrites).toBe(false),
		);
		expect(appended).toEqual([
			expect.objectContaining({
				parentNodeId: "base",
				patch: expect.stringContaining("Unsent"),
			}),
		]);
		second.unmount();
		expect(
			JSON.stringify(Object.fromEntries(storageItems(storage))),
		).not.toContain("Unsent");
	});

	it("wait on the device while the reviewer may only comment", async () => {
		const storage = createMemoryStorage();
		reviewer.canSave = false;
		const first = await openShared(storage);
		first.type(UNSENT);
		first.unmount();
		await wait(20);

		answers["review:documentShareState"] = { role: "commenter", shared: true };
		const commenting = await openShared(storage);
		expect(commenting.editor.text).toBe(SHARED);
		commenting.unmount();

		Object.assign(answers, answersAtStart);
		reviewer.canSave = true;
		const second = await openShared(storage);
		expect(second.editor.text).toBe(UNSENT);
		second.unmount();
	});

	it("stay on the device when an earlier save is answered while the document opens again", async () => {
		const storage = createMemoryStorage();
		reviewer.canSave = false;
		const first = await openShared(storage);
		first.type(UNSENT);
		await wait(20);
		reviewer.canSave = true;
		const answer = Promise.withResolvers<void>();
		reviewer.answer = answer.promise;
		first.unmount();

		const claim = Promise.withResolvers<void>();
		vi.stubGlobal("navigator", {
			locks: {
				request: async (
					name: string,
					_: unknown,
					use: (lock: { name: string }) => unknown,
				) => {
					if (name.startsWith("recto:item:")) await claim.promise;
					return use({ name });
				},
			},
		});
		const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
		const opening = openShared(storage);
		await pause();
		answer.resolve();
		await pause();
		expect(appended).toHaveLength(1);
		claim.resolve();
		const second = await opening;
		expect(second.editor.text).toBe(UNSENT);
		second.unmount();
	});

	it("come back in the same tab when the browser can't store them, and closing the tab warns until then", async () => {
		const storage = createMemoryStorage();
		storage.setItem = () => {
			throw new DOMException("full", "QuotaExceededError");
		};
		reviewer.canSave = false;
		const first = await openShared(storage);
		first.type(UNSENT);
		expect(first.paneSync()?.hasUnstoredWork()).toBe(true);
		first.unmount();
		await wait(20);
		expect(toasts).toEqual([expect.stringContaining("Keep this tab open")]);
		expect(closeTab()).toBe("warned");

		reviewer.canSave = true;
		const second = await openShared(storage);
		expect(second.editor.text).toBe(UNSENT);
		await vi.waitFor(() => expect(appended).toHaveLength(1));
		await wait(20);
		second.unmount();
		expect(closeTab()).toBe("closed");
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
