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
import { HeldPlaces } from "@/lib/editor/held-places";
import {
	MilkdownEditor,
	type MilkdownEditorHandle,
} from "@/lib/editor/milkdown";
import { FLAG_GUARD } from "@/lib/markdown/flags";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";

import { type UseFlagsResult, useFlags } from "./use-flags";

const toasts: string[] = [];
vi.mock("@/lib/ui/toast", () => ({
	toast: (message: string) => toasts.push(message),
}));

const documentId = "doc" as Id<"documents">;
const workspace = { activePaneId: "pane" } as WorkspaceState;
const MODES = ["rich", "raw", "vim"] as const;
type Mode = (typeof MODES)[number];
type LateEvent = "blur" | "Enter" | "Escape";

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

	function Studio({ activeDocId }: { activeDocId: typeof documentId }) {
		flags = useFlags({
			activeDocId,
			workspace,
			registry,
			syncedMarkdown: "",
			isShown: false,
		});
		const { draft, writeNote, saveNote, closeDraft } = flags;
		return (
			draft &&
			createElement(FlagNoteField, {
				key: draft.id,
				draft,
				onWrite: writeNote,
				onSave: saveNote,
				onClose: closeDraft,
			})
		);
	}

	const show = (readOnly: boolean, activeDocId: typeof documentId | null) =>
		act(async () =>
			root.render([
				mode === "rich"
					? createElement(MilkdownEditor, {
							key: "editor",
							ref: richRef,
							readOnly,
						})
					: createElement(CodeMirrorEditor, {
							key: "editor",
							ref: codeRef,
							vimEnabled: mode === "vim",
							readOnly,
						}),
				createElement(CodeMirrorEditor, {
					key: "other",
					ref: otherRef,
					vimEnabled: false,
				}),
				activeDocId && createElement(Studio, { key: "studio", activeDocId }),
			]),
		);
	await show(false, documentId);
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
	const putCaretAfter = (words: string) => {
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
	};
	return {
		field,
		setReadOnly: (readOnly: boolean) => show(readOnly, documentId),
		addFlagThenLeave: async (nextDocId: typeof documentId | null) => {
			act(() => flags?.addFlag());
			await show(false, nextDocId);
			await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
		},
		replaceField: (replace: "flag" | "new flag", late: LateEvent) =>
			act(async () => {
				const old = field();
				if (replace === "flag")
					window.dispatchEvent(
						new CustomEvent(FLAG_CLICK_EVENT, { detail: { index: 1 } }),
					);
				else flags?.addFlag();
				await new Promise((resolve) => setTimeout(resolve, 0));
				old?.dispatchEvent(
					late === "blur"
						? new FocusEvent("focusout", { bubbles: true })
						: new KeyboardEvent("keydown", { key: late, bubbles: true }),
				);
			}),
		read: () => handle?.getCanonicalMarkdown(),
		readOther: () => otherRef.current?.getCanonicalMarkdown(),
		switchEditor: () => {
			isOtherShown = true;
		},
		receive: (text: string) => act(() => handle?.takeChanges?.(text)),
		putCaretAfter,
		addFlagAfter: async (words: string) => {
			putCaretAfter(words);
			await act(async () => {
				flags?.addFlag();
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
		},
		addFlagOnNewLine: async () => {
			if (!pmView) throw new Error("only Rich keeps an empty last line");
			const { doc, schema, tr } = pmView.state;
			const line = schema.nodes.paragraph?.create();
			if (!line) throw new Error("no paragraph");
			const end = doc.content.size;
			tr.insert(end, line);
			pmView.dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)));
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

	it.each([
		["a new flag", "Alpha beta gamma.\n"],
		["its flag", "Alpha beta<!--flag: old--> gamma.\n"],
	])("keeps the words for %s until the text can be edited", async (_, text) => {
		const studio = await open(mode, text);
		if (text.includes("flag")) studio.openFlag(0);
		else await studio.addFlagAfter("beta");
		studio.write("my note");
		await studio.setReadOnly(true);
		studio.press("Enter");
		expect(studio.read()).toBe(text);
		expect(studio.field()?.value).toBe("my note");
		expect(toasts).toEqual([
			"Note not saved because the text can't be edited now. Try again in a moment.",
		]);
		await studio.setReadOnly(false);
		studio.press("Enter");
		expect(studio.read()).toBe("Alpha beta<!--flag: my note--> gamma.\n");
		expect(studio.field()).toBeNull();
	});

	it("saves its words to its own flag when another flag takes its number", async () => {
		const studio = await open(mode, "Top.\n\nAlpha<!--flag: mine-->.\n");
		studio.openFlag(0);
		studio.write("my note");
		studio.receive("Top<!--flag: theirs-->.\n\nAlpha<!--flag: mine-->.\n");
		studio.openFlag(0);
		expect(studio.field()?.value).toBe("theirs");
		studio.press("Enter");
		expect(studio.read()).toBe(
			"Top<!--flag: theirs-->.\n\nAlpha<!--flag: my note-->.\n",
		);
		expect(toasts).toEqual([]);
	});

	it("lands before the flag that is opened next, and that flag still opens", async () => {
		const studio = await open(mode, "Alpha beta gamma<!--flag: other-->.\n");
		await studio.addFlagAfter("beta");
		studio.write("my note");
		studio.openFlag(0);
		expect(studio.field()?.value).toBe("other");
		studio.write("changed");
		studio.press("Enter");
		expect(studio.read()).toBe(
			"Alpha beta<!--flag: my note--> gamma<!--flag: changed-->.\n",
		);
	});

	it("is saved when a new flag is opened somewhere else", async () => {
		const studio = await open(mode, "Alpha beta<!--flag: old--> gamma.\n");
		studio.openFlag(0);
		studio.write("my note");
		await studio.addFlagAfter("gamma");
		expect(studio.field()?.value).toBe("");
		studio.write("second");
		studio.press("Enter");
		expect(studio.read()).toBe(
			"Alpha beta<!--flag: my note--> gamma<!--flag: second-->.\n",
		);
	});

	it("stays open when its words can't be saved and another flag is opened", async () => {
		const theirs = "Top<!--flag: theirs-->.\n\nAlpha.\n";
		const studio = await open(mode, "Top.\n\nAlpha<!--flag: mine-->.\n");
		studio.openFlag(0);
		studio.write("my note");
		studio.receive(theirs);
		studio.openFlag(0);
		expect(studio.field()?.value).toBe("my note");
		await studio.addFlagAfter("Alpha");
		expect(studio.field()?.value).toBe("my note");
		expect(studio.read()).toBe(theirs);
		expect(toasts).toHaveLength(2);
	});

	it("stays open when a flag is added at the same caret again", async () => {
		const studio = await open(mode, "Alpha beta gamma.\n");
		await studio.addFlagAfter("beta");
		studio.write("my note");
		await studio.addFlagAfter("beta");
		expect(studio.field()?.value).toBe("my note");
		expect(studio.read()).toBe("Alpha beta gamma.\n");
	});

	it.each([
		"Enter",
		"Escape",
	])("closes on %s with no message when it is empty and its place is gone", async (key) => {
		const studio = await open(mode, "Top.\n\nAlpha beta gamma.\n\nEnd.\n");
		await studio.addFlagAfter("beta");
		studio.receive("Top.\n\nEnd.\n");
		studio.press(key);
		expect(studio.field()).toBeNull();
		expect(studio.read()).toBe("Top.\n\nEnd.\n");
		expect(toasts).toEqual([]);
	});

	it.each([
		"Enter",
		"Escape",
	])("closes on %s with no message when it is empty and the text is read-only", async (key) => {
		const studio = await open(mode, "Alpha beta gamma.\n");
		await studio.addFlagAfter("beta");
		await studio.setReadOnly(true);
		studio.press(key);
		expect(studio.field()).toBeNull();
		expect(studio.read()).toBe("Alpha beta gamma.\n");
		expect(toasts).toEqual([]);
	});

	it.each([
		["flag", "blur"],
		["flag", "Enter"],
		["flag", "Escape"],
		["new flag", "blur"],
		["new flag", "Enter"],
		["new flag", "Escape"],
	] as const)("leaves the %s that replaced it alone on a late %s", async (replace, late) => {
		const text = "One<!--flag: a--> two<!--flag: b--> three.\n";
		const studio = await open(mode, text);
		studio.putCaretAfter("three");
		studio.openFlag(0);
		studio.write("my note");
		await studio.replaceField(replace, late);
		expect(studio.read()).toBe(text.replace("flag: a", "flag: my note"));
		expect(studio.field()?.value).toBe(replace === "flag" ? "b" : "");
		expect(toasts).toEqual([]);
	});

	it.each([
		["another document opens", "other" as typeof documentId],
		["the studio closes", null],
	])("does not open when %s first", async (_, nextDocId) => {
		const hold = vi.spyOn(HeldPlaces.prototype, "hold");
		const studio = await open(mode, "Alpha beta gamma.\n");
		await studio.addFlagThenLeave(nextDocId);
		expect(studio.field()).toBeNull();
		expect(hold).not.toHaveBeenCalled();
	});

	it.each([
		["in the middle", "Alpha beta", "Alpha beta<!--flag: my note--> gamma."],
		["at the end", "gamma.", "Alpha beta gamma.<!--flag: my note-->"],
	])("stays in its paragraph %s when another window adds one above", async (_, before, expected) => {
		const studio = await open(mode, "Alpha beta gamma.\n");
		await studio.addFlagAfter(before);
		studio.write("my note");
		studio.receive("Top.\n\nAlpha beta gamma.\n");
		studio.press("Enter");
		expect(studio.read()).toBe(`Top.\n\n${expected}\n`);
		expect(toasts).toEqual([]);
	});

	it("holds no place after it was replaced or closed", async () => {
		const hold = vi.spyOn(HeldPlaces.prototype, "hold");
		const studio = await open(
			mode,
			"Alpha<!--flag: a--> beta<!--flag: b--> gamma.\n",
		);
		studio.openFlag(0);
		studio.openFlag(1);
		const isHeld = () =>
			hold.mock.results.map(
				({ value }, at) =>
					(hold.mock.contexts[at] as HeldPlaces).find(value) !== null,
			);
		expect(isHeld()).toEqual([false, true]);
		studio.press("Escape");
		expect(isHeld()).toEqual([false, false]);
	});
});

it("stays at the start of its paragraph in Rich when another window adds one above", async () => {
	const studio = await open("rich", "Alpha beta gamma.\n");
	await studio.addFlagAfter("");
	studio.write("my note");
	studio.receive("Top.\n\nAlpha beta gamma.\n");
	studio.press("Enter");
	expect(studio.read()).toBe(
		`Top.\n\n${FLAG_GUARD}<!--flag: my note-->Alpha beta gamma.\n`,
	);
});

it("keeps the words in the field on Rich's empty last line when another window edits above", async () => {
	const studio = await open("rich", "Hello.\n");
	await studio.addFlagOnNewLine();
	studio.write("my note");
	studio.receive("Hello from another window.\n");
	studio.press("Enter");
	expect(studio.read()).toBe("Hello from another window.\n");
	expect(studio.field()?.value).toBe("my note");
	expect(toasts).toHaveLength(1);
});
