import { EditorView } from "@codemirror/view";
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { FlagNoteField } from "@/components/flags/flag-note-field";
import { SidePanelOpening } from "@/components/side-panel-opening";
import type { Id } from "@/convex/_generated/dataModel";
import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "@/lib/editor/codemirror/editor";
import type { EditorHandle } from "@/lib/editor/handle";
import {
	MilkdownEditor,
	type MilkdownEditorHandle,
} from "@/lib/editor/milkdown";
import { type LazyModule, lazyModule } from "@/lib/loading/lazy-module";
import { type UseFlagsResult, useFlags } from "@/lib/studio/use-flags";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";

import { FlagNote } from "./flag-note";

type Dialogs = { FlagNoteField: typeof FlagNoteField };
const studio = vi.hoisted((): { dialogs?: LazyModule<Dialogs> } => ({}));
vi.mock("@/lib/studio/load", () => ({
	get studioDialogs() {
		return studio.dialogs;
	},
	studioPanels: { load: () => new Promise(() => {}) },
}));
vi.mock("@/lib/ui/toast", () => ({ toast: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const TEXT = "Alpha beta.\n";
const BOX = { left: 0, right: 0, top: 0, bottom: 0 };
const activeDocId = "doc" as Id<"documents">;
const workspace = { activePaneId: "pane" } as WorkspaceState;

async function mount(mode: "rich" | "raw", hasPendingPanel = false) {
	const imports: PromiseWithResolvers<Dialogs>[] = [];
	studio.dialogs = lazyModule(() => {
		const next = Promise.withResolvers<Dialogs>();
		imports.push(next);
		return next.promise;
	});
	vi.spyOn(EditorView.prototype, "coordsAtPos").mockReturnValue(BOX);
	const rich = createRef<MilkdownEditorHandle>();
	const code = createRef<CodeMirrorEditorHandle>();
	const getHandle = (): EditorHandle | null => rich.current ?? code.current;
	const registry = new DocumentModelRegistry();
	vi.spyOn(registry, "getPrimaryHandle").mockImplementation(getHandle);
	const onChange = vi.fn();
	let flags: UseFlagsResult | undefined;
	function Studio() {
		flags = useFlags({
			activeDocId,
			workspace,
			registry,
			syncedMarkdown: "",
			isShown: false,
		});
		return <FlagNote flags={flags} />;
	}
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	onTestFinished(() => {
		act(() => root.unmount());
		host.remove();
		vi.restoreAllMocks();
	});
	await act(async () =>
		root.render([
			mode === "rich"
				? createElement(MilkdownEditor, { key: "rich", ref: rich, onChange })
				: createElement(CodeMirrorEditor, {
						key: "raw",
						ref: code,
						vimEnabled: false,
						onChange,
					}),
			<Studio key="studio" />,
			hasPendingPanel && (
				<SidePanelOpening key="panel" isTask takesFocus onClose={() => {}} />
			),
		]),
	);
	if (mode === "rich") {
		await vi.waitFor(() => expect(rich.current?.getPmView()).toBeTruthy());
	}
	const pmView = rich.current?.getPmView();
	if (pmView) vi.spyOn(pmView, "coordsAtPos").mockReturnValue(BOX);
	act(() => getHandle()?.seed(TEXT, { programmatic: true }));
	onChange.mockClear();
	return {
		imports,
		onChange,
		read: () => getHandle()?.getCanonicalMarkdown() ?? "",
		addFlag: () =>
			act(async () => {
				flags?.addFlag();
				await new Promise((resolve) => setTimeout(resolve, 5));
			}),
		type: (text: string) => {
			const note = document.activeElement;
			if (!(note instanceof HTMLInputElement)) throw new Error("no note field");
			act(() => {
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(note, text);
				note.dispatchEvent(new Event("input", { bubbles: true }));
			});
		},
		press: (key: string) =>
			act(() => {
				document.activeElement?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key,
						bubbles: true,
						cancelable: true,
					}),
				);
			}),
	};
}

const flagsIn = (markdown: string) => markdown.match(/<!--flag.*?-->/g) ?? [];

it.each([
	"rich",
	"raw",
] as const)("adds no flag to the %s draft when the note does not load, and one when it does", async (mode) => {
	const page = await mount(mode);
	await page.addFlag();
	await act(async () => page.imports[0]?.reject(new Error("offline")));

	expect(page.read()).toBe(TEXT);
	expect(page.onChange).not.toHaveBeenCalled();

	await page.addFlag();
	await act(async () => page.imports[1]?.resolve({ FlagNoteField }));
	expect(document.activeElement?.getAttribute("aria-label")).toBe("Flag note");
	page.press("Enter");

	expect(flagsIn(page.read())).toHaveLength(1);
});

it("adds a bare flag when the writer presses Escape before the note loads", async () => {
	const page = await mount("raw");
	await page.addFlag();
	page.press("Escape");
	await act(async () => page.imports[0]?.resolve({ FlagNoteField }));

	expect(flagsIn(page.read())).toEqual(["<!--flag-->"]);
	expect(document.querySelector("[aria-label='Flag note']")).toBeNull();
});

it.each([
	"rich",
	"raw",
] as const)("keeps the focus in the note over the %s draft while a side panel loads", async (mode) => {
	const page = await mount(mode, true);
	await page.addFlag();
	await act(async () => page.imports[0]?.resolve({ FlagNoteField }));

	const note = document.activeElement;
	expect(note?.getAttribute("aria-label")).toBe("Flag note");
	expect(page.onChange).not.toHaveBeenCalled();
	expect(page.read()).toBe(TEXT);

	page.type("myNote");
	page.press("Enter");

	expect(flagsIn(page.read())).toEqual(["<!--flag: myNote-->"]);
	expect(page.onChange).toHaveBeenCalledTimes(1);
});
