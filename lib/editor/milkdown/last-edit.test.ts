import { act, createElement, createRef, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { BridgeSession } from "@/lib/bridge/coordinator";
import { loadDraft } from "@/lib/sync/draft-buffer";
import { createMemoryStorage } from "@/lib/sync/memory-storage";
import { useDocumentSync } from "@/lib/sync/use-document-sync";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";

import { MilkdownEditor, type MilkdownEditorHandle } from "./index";

vi.mock("convex/react", () => ({
	useMutation: () => () => new Promise(() => {}),
}));

const DOC_ID = "doc1" as Id<"documents">;
const SAVED = "It was not a large market.\n";

async function openInRich(bridgeSession?: BridgeSession) {
	const registry = new DocumentModelRegistry();
	const richRef = createRef<MilkdownEditorHandle>();
	let onChange = () => {};

	function SyncHost() {
		const sync = useDocumentSync({
			documentId: DOC_ID,
			getEditorHandle: () => registry.getPrimaryHandle(DOC_ID, "pane"),
			serverMarkdown: SAVED,
			serverUpdatedAt: 1_000,
			enabled: true,
			reconcileRemote: () => true,
		});
		onChange = sync.handleEditorChange;
		return null;
	}

	function Pane() {
		useEffect(() => {
			registry.acquire(DOC_ID);
			registry.registerPane(DOC_ID, {
				paneId: "pane",
				mode: "rich",
				richRef,
				cmRef: { current: null },
			});
			return () => registry.unregisterPane(DOC_ID, "pane");
		}, []);
		return createElement(MilkdownEditor, {
			ref: richRef,
			bridgeSession,
			onChange: () => onChange(),
		});
	}

	const root = createRoot(document.createElement("div"));
	await act(async () => {
		root.render([
			createElement(SyncHost, { key: "host" }),
			createElement(Pane, { key: "pane" }),
		]);
	});
	await vi.waitFor(() => expect(richRef.current?.getPmView()).toBeTruthy());
	richRef.current?.seed(SAVED, { programmatic: true });
	await act(() => new Promise((resolve) => setTimeout(resolve, 300)));

	return {
		makeList: (text: string) =>
			act(() => {
				const view = richRef.current?.getPmView();
				if (!view) throw new Error("editor is not ready");
				view.dispatch(
					view.state.tr.insertText(text, 1, view.state.doc.content.size - 1),
				);
				richRef.current?.runFormat("bulletList");
			}),
		seed: (markdown: string) =>
			act(() => richRef.current?.seed(markdown, { programmatic: true })),
		type(text: string) {
			const view = richRef.current?.getPmView();
			if (!view) throw new Error("editor is not ready");
			view.dispatch(
				view.state.tr.insertText(text, view.state.doc.content.size - 1),
			);
		},
		close: () => act(() => root.unmount()),
	};
}

describe("the last words typed in Rich", () => {
	beforeEach(() => {
		(
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT = true;
		vi.stubGlobal("localStorage", createMemoryStorage());
	});

	it("reach the stored draft when the editor closes at once", async () => {
		const editor = await openInRich();
		editor.type(" EXPIRED");
		editor.close();
		expect(loadDraft(DOC_ID)?.markdown).toContain("EXPIRED");
	});

	it("reach the stored draft when the page is reloaded at once", async () => {
		const editor = await openInRich();
		editor.type(" RELOADED");
		act(() => {
			window.dispatchEvent(new Event("pagehide"));
		});
		expect(loadDraft(DOC_ID)?.markdown).toContain("RELOADED");
		editor.close();
	});

	it("reach the stored draft when the Raw pane can't show them", async () => {
		const session = new BridgeSession(SAVED);
		vi.spyOn(session, "handleRichUpdate").mockImplementation(() => {
			throw new Error("the Raw pane is gone");
		});
		const editor = await openInRich(session);
		vi.useFakeTimers();
		editor.type(" KEPT");
		expect(() => vi.runOnlyPendingTimers()).toThrow("the Raw pane is gone");
		vi.useRealTimers();
		expect(loadDraft(DOC_ID)?.markdown).toContain("KEPT");
		editor.close();
	});

	it("are warned about when the page is closed at once", async () => {
		const editor = await openInRich();
		const isCloseHeld = () => {
			const closing = new Event("beforeunload", { cancelable: true });
			act(() => {
				window.dispatchEvent(closing);
			});
			return closing.defaultPrevented;
		};
		expect(isCloseHeld()).toBe(false);
		editor.type(" CLOSED");
		expect(isCloseHeld()).toBe(true);
		editor.close();
	});

	it("are reported before other text replaces them, and only then", async () => {
		const editor = await openInRich();
		editor.type(" REPLACED");
		editor.seed("Text from history.\n");
		expect(loadDraft(DOC_ID)?.markdown).toContain("REPLACED");

		localStorage.clear();
		await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
		editor.close();
		expect(loadDraft(DOC_ID)).toBeNull();
	});

	it("are reported when they put back the text an undo has just removed", async () => {
		const editor = await openInRich();
		editor.type(" AGAIN");
		await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
		editor.seed(SAVED);
		localStorage.clear();
		editor.type(" AGAIN");
		await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
		expect(loadDraft(DOC_ID)?.markdown).toContain("AGAIN");
		editor.close();
	});

	it("are reported when a new list reads the same as the one an undo removed", async () => {
		const editor = await openInRich();
		editor.seed("- item\n");
		await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
		editor.seed("Plain\n");
		localStorage.clear();
		editor.makeList("item");
		await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
		expect(loadDraft(DOC_ID)?.markdown).toContain("item");
		editor.close();
	});

	it("are not invented when the writer typed nothing", async () => {
		const editor = await openInRich();
		localStorage.clear();
		editor.close();
		expect(loadDraft(DOC_ID)).toBeNull();
	});
});
