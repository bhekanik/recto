import { createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "@/lib/editor/codemirror/editor";
import {
	MilkdownEditor,
	type MilkdownEditorHandle,
} from "@/lib/editor/milkdown";
import type { OpeningDraft } from "@/lib/studio/use-document-actions";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import { OpeningDocument } from "./opening-document";

const id = "new" as Id<"documents">;
function mount(mode: "rich" | "raw") {
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	onTestFinished(() => {
		root.unmount();
		host.remove();
	});
	const richRef = createRef<MilkdownEditorHandle>();
	const cmRef = createRef<CodeMirrorEditorHandle>();
	const registry = new DocumentModelRegistry();
	const finish = vi.fn();
	function show(target: OpeningDraft["target"]) {
		flushSync(() =>
			root.render(
				<>
					{mode === "rich" ? (
						<MilkdownEditor ref={richRef} />
					) : (
						<CodeMirrorEditor ref={cmRef} vimEnabled={false} />
					)}
					<OpeningDocument
						draft={{ target, paneId: "p" }}
						finish={finish}
						activeId={target === id ? id : null}
						paneId="p"
						registry={registry}
					/>
				</>,
			),
		);
	}
	show("waiting");
	const field = host.querySelector(
		"textarea[aria-label='New document']",
	) as HTMLTextAreaElement;
	expect(document.activeElement).toBe(field);
	field.value = "first words";
	return {
		show,
		field,
		finish,
		host,
		richRef,
		cmRef,
		register() {
			registry.acquire(id);
			registry.registerPane(id, { mode, paneId: "p", richRef, cmRef });
		},
	};
}

it.each([
	"rich",
	"raw",
] as const)("hands early typing to the new %s editor once", async (mode) => {
	const draft = mount(mode);
	await vi.waitFor(() =>
		expect(
			draft.richRef.current?.getPmView() ?? draft.cmRef.current?.getCmView(),
		).toBeTruthy(),
	);
	const editor = draft.richRef.current ?? draft.cmRef.current;
	draft.field.dispatchEvent(new Event("compositionstart", { bubbles: true }));
	draft.show(id);
	draft.register();
	await new Promise((resolve) => setTimeout(resolve, 60));
	expect(draft.finish).not.toHaveBeenCalled();
	expect(editor?.getCanonicalMarkdown().trim()).toBe("");
	draft.field.value += " here";
	draft.field.dispatchEvent(new Event("compositionend", { bubbles: true }));
	await vi.waitFor(() => expect(draft.finish).toHaveBeenCalledOnce());
	expect(editor?.getCanonicalMarkdown().trim()).toBe("first words here");
});

it("keeps the text available if creation fails", async () => {
	const draft = mount("raw");
	draft.show("failed");
	await vi.waitFor(() =>
		expect(draft.host.querySelector('[role="alert"]')).toBeTruthy(),
	);
	expect(draft.field.value).toBe("first words");
	expect(draft.finish).not.toHaveBeenCalled();
});
