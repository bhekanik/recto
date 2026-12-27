import { EditorView } from "@codemirror/view";
import { TextSelection } from "@milkdown/prose/state";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FlagNoteField } from "@/components/flags/flag-note-field";
import type { Id } from "@/convex/_generated/dataModel";
import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "@/lib/editor/codemirror/editor";
import { FLAG_CLICK_EVENT } from "@/lib/editor/flags";
import type { EditorHandle } from "@/lib/editor/handle";
import {
	MilkdownEditor,
	type MilkdownEditorHandle,
} from "@/lib/editor/milkdown";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";

import { draftKey, type UseFlagsResult, useFlags } from "./use-flags";

const toasts: string[] = [];
vi.mock("@/lib/ui/toast", () => ({
	toast: (message: string) => toasts.push(message),
}));

const documentId = "doc" as Id<"documents">;
const workspace = { activePaneId: "pane" } as WorkspaceState;
const MODES = ["rich", "raw", "vim"] as const;
type Mode = (typeof MODES)[number];

const BOX = { left: 0, right: 0, top: 0, bottom: 0 };
let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	vi.spyOn(EditorView.prototype, "coordsAtPos").mockReturnValue(BOX);
	toasts.length = 0;
	root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
	act(() => root.unmount());
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

async function open(mode: Mode, markdown: string) {
	const richRef = createRef<MilkdownEditorHandle>();
	const codeRef = createRef<CodeMirrorEditorHandle>();
	const registry = new DocumentModelRegistry();
	const otherRef = createRef<CodeMirrorEditorHandle>();
	let isOtherShown = false;
	const handleNow = (): EditorHandle | null => {
		if (isOtherShown) return otherRef.current;
		return mode === "rich" ? richRef.current : codeRef.current;
	};
	vi.spyOn(registry, "getPrimaryHandle").mockImplementation(handleNow);
	let flags: UseFlagsResult | undefined;

	function Studio() {
		flags = useFlags({
			activeDocId: documentId,
			workspace,
			registry,
			syncedMarkdown: "",
			isShown: false,
		});
		const { draft, saveNote, closeDraft } = flags;
		return (
			draft &&
			createElement(FlagNoteField, {
				key: draftKey(draft),
				draft,
				onSave: saveNote,
				onClose: closeDraft,
			})
		);
	}

	await act(async () =>
		root.render([
			mode === "rich"
				? createElement(MilkdownEditor, { key: "editor", ref: richRef })
				: createElement(CodeMirrorEditor, {
						key: "editor",
						ref: codeRef,
						vimEnabled: mode === "vim",
					}),
			createElement(CodeMirrorEditor, {
				key: "other",
				ref: otherRef,
				vimEnabled: false,
			}),
			createElement(Studio, { key: "studio" }),
		]),
	);
	if (mode === "rich")
		await vi.waitFor(() => expect(richRef.current?.getPmView()).toBeTruthy());
	const handle = handleNow();
	const pmView = richRef.current?.getPmView();
	if (pmView) vi.spyOn(pmView, "coordsAtPos").mockReturnValue(BOX);
	act(() => {
		handle?.seed(markdown, { programmatic: true });
		otherRef.current?.seed(markdown, { programmatic: true });
	});

	const field = () =>
		document.querySelector<HTMLInputElement>('[aria-label="Flag note"]');
	return {
		field,
		read: () => handle?.getCanonicalMarkdown(),
		readOther: () => otherRef.current?.getCanonicalMarkdown(),
		switchEditor: () => {
			isOtherShown = true;
		},
		receive: (text: string) => act(() => handle?.takeChanges?.(text)),
		addFlagAfter: async (words: string) => {
			const view = codeRef.current?.getCmView();
			if (pmView) {
				let at = 0;
				pmView.state.doc.descendants((node, pos) => {
					const index = node.text?.indexOf(words) ?? -1;
					if (index >= 0) at = pos + index + words.length;
				});
				const { doc, tr } = pmView.state;
				pmView.dispatch(tr.setSelection(TextSelection.create(doc, at)));
			} else if (view) {
				const at = view.state.doc.toString().indexOf(words) + words.length;
				view.dispatch({ selection: { anchor: at } });
			}
			await act(async () => {
				flags?.addFlag();
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
		},
		openFlag: (index: number) =>
			act(() => {
				window.dispatchEvent(
					new CustomEvent(FLAG_CLICK_EVENT, { detail: { index } }),
				);
			}),
		write: (note: string) => {
			const input = field();
			if (!input) throw new Error("no note field is open");
			const setValue = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			act(() => {
				setValue?.call(input, note);
				input.dispatchEvent(new Event("input", { bubbles: true }));
			});
		},
		press: (key: string) =>
			act(() => {
				field()?.dispatchEvent(
					new KeyboardEvent("keydown", { key, bubbles: true }),
				);
			}),
	};
}

describe.each(MODES)("a flag note that is open in %s", (mode) => {
	it("puts a new flag where it was opened when the text above grows", async () => {
		const studio = await open(mode, "Top.\n\nAlpha beta gamma.\n");
		await studio.addFlagAfter("beta");
		studio.write("my note");
		studio.receive("Top with much longer text here.\n\nAlpha beta gamma.\n");
		studio.press("Enter");
		expect(studio.read()).toBe(
			"Top with much longer text here.\n\nAlpha beta<!--flag: my note--> gamma.\n",
		);
		expect(studio.field()).toBeNull();
		expect(toasts).toEqual([]);
	});

	it("goes to its own flag when another window adds one above", async () => {
		const studio = await open(
			mode,
			"Top.\n\nAlpha beta<!--flag: mine--> gamma.\n",
		);
		studio.openFlag(0);
		studio.write("my note");
		studio.receive(
			"Top<!--flag: theirs-->.\n\nAlpha beta<!--flag: mine--> gamma.\n",
		);
		studio.press("Enter");
		expect(studio.read()).toBe(
			"Top<!--flag: theirs-->.\n\nAlpha beta<!--flag: my note--> gamma.\n",
		);
		expect(studio.field()).toBeNull();
		expect(toasts).toEqual([]);
	});

	it.each([
		["removed the flag", "Top<!--flag: theirs-->.\n\nAlpha beta gamma.\n"],
		["wrote another note in it", "Top.\n\nAlpha beta<!--flag: new--> gamma.\n"],
	])("stays in the field when another window %s", async (_, theirs) => {
		const studio = await open(
			mode,
			"Top.\n\nAlpha beta<!--flag: mine--> gamma.\n",
		);
		studio.openFlag(0);
		studio.write("my note");
		studio.receive(theirs);
		for (const _ of ["first", "second"]) studio.press("Enter");
		expect(studio.read()).toBe(theirs);
		expect(studio.field()?.value).toBe("my note");
		expect(toasts).toHaveLength(2);
		studio.press("Escape");
		expect(studio.field()).toBeNull();
		expect(studio.read()).toBe(theirs);
	});

	it("stays in the field when the place of a new flag is gone", async () => {
		const studio = await open(mode, "Top.\n\nAlpha beta gamma.\n\nEnd.\n");
		await studio.addFlagAfter("beta");
		studio.write("my note");
		studio.receive("Top.\n\nEnd.\n");
		studio.press("Enter");
		expect(studio.read()).toBe("Top.\n\nEnd.\n");
		expect(studio.field()?.value).toBe("my note");
		expect(toasts).toHaveLength(1);
	});

	it("stays in the field when another editor took over", async () => {
		const text = "Top.\n\nAlpha beta gamma.\n";
		const studio = await open(mode, text);
		await studio.addFlagAfter("beta");
		studio.write("my note");
		studio.switchEditor();
		studio.press("Enter");
		expect(studio.read()).toBe(text);
		expect(studio.readOther()).toBe(text);
		expect(studio.field()?.value).toBe("my note");
		expect(toasts).toHaveLength(1);
	});
});
