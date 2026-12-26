import {
	act,
	createElement,
	forwardRef,
	useImperativeHandle,
	useRef,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { dispatchOpenSearch } from "@/lib/editor/codemirror";
import { SWITCH_MODE_EVENT } from "@/lib/events";
import type { Mode } from "@/lib/modes/types";

type Editor = { text: string; onChange: () => void };
type Load = { finish: () => void; fail: () => void };

const studio = vi.hoisted(() => ({
	rich: null as Editor | null,
	raw: null as Editor | null,
	loads: {} as Record<string, Load[]>,
	mode: "rich" as string,
	saved: "Saved.\n",
	searches: 0,
	toasts: [] as string[],
	show: () => {},
}));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ getToken: vi.fn() }) }));
vi.mock("convex/react", () => ({
	useConvex: () => null,
	useQuery_experimental: () => ({ status: "success", data: [] }),
}));
vi.mock("@/lib/proofing/use-writing-check", () => ({
	useWritingCheck: () => ({ needsBrowserSpelling: false }),
}));
vi.mock("@/lib/studio/settings-context", () => ({
	useStudioSettingsContext: () => ({}),
}));
vi.mock("@/lib/ui/toast", () => ({
	toast: (message: string) => studio.toasts.push(message),
}));
vi.mock("@/lib/loading/when-idle", () => ({ whenIdle: () => () => {} }));
async function slowEditors() {
	const { lazyModule } = await import("@/lib/loading/lazy-module");
	const fakeEditor = (kind: "rich" | "raw") =>
		forwardRef(function Fake({ onChange }: { onChange?: () => void }, ref) {
			const editor = useRef<Editor>({ text: "", onChange: () => {} });
			editor.current.onChange = onChange ?? (() => {});
			studio[kind] = editor.current;
			useImperativeHandle(ref, () => ({
				seed: (markdown: string) => {
					editor.current.text = markdown;
				},
				getCanonicalMarkdown: () => editor.current.text,
				getPmView: () => null,
				getParser: () => null,
				getCmView: () => null,
				getRootElement: () => null,
				focus: () => {},
				exportCaret: () => ({ offset: 0, anchor: 0, head: 0 }),
				importCaret: () => {},
				openSearch: () => {
					studio.searches += 1;
				},
				setMeta: () => {},
				setCommentHighlights: () => {},
				setWritingMarks: () => {},
				setLabMarks: () => {},
			}));
			return null;
		});
	const slow = <T,>(name: string, module: T) =>
		lazyModule(
			() =>
				new Promise<T>((resolve, reject) => {
					studio.loads[name] = [
						...(studio.loads[name] ?? []),
						{
							finish: () => resolve(module),
							fail: () => reject(new Error("ChunkLoadError")),
						},
					];
				}),
		);
	const richEditor = slow("rich", { MilkdownEditor: fakeEditor("rich") });
	const codeEditor = slow("raw", { CodeMirrorEditor: fakeEditor("raw") });
	const previewPane = slow("preview", { PreviewPane: () => null });
	return {
		richEditor,
		codeEditor,
		previewPane,
		loadEditors: () => {},
		editorForMode: (mode: Mode) =>
			({
				rich: richEditor,
				raw: codeEditor,
				vim: codeEditor,
				preview: previewPane,
			})[mode],
	};
}
vi.mock("@/lib/workspace/workspace-context", async () => {
	const { DocumentModelRegistry } = await import(
		"@/lib/workspace/document-registry"
	);
	const workspace = {
		workspace: { activePaneId: "pane" },
		actions: {
			setPaneViewState: () => {},
			setPaneMode: (_paneId: string, mode: string) => {
				studio.mode = mode;
				studio.show();
			},
		},
		registry: new DocumentModelRegistry(),
		getDocumentHistory: () => null,
	};
	const sync = {
		get markdown() {
			return studio.saved;
		},
		projectionGeneration: "g1",
		handleEditorChange: () => {},
		flushHistory: () => {},
		flushMarkdown: async () => {},
	};
	return {
		useWorkspace: () => workspace,
		useBridgeSession: () => null,
		useDocumentSyncFor: () => sync,
	};
});

let root: Root;

beforeEach(async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.resetModules();
	vi.doMock("@/lib/editor/load", slowEditors);
	Object.assign(studio, {
		rich: null,
		raw: null,
		loads: {},
		mode: "rich",
		searches: 0,
		toasts: [],
	});
	root = createRoot(document.body.appendChild(document.createElement("div")));
	const { PaneEditor } = await import("./pane-editor");
	const noop = () => {};
	studio.show = () =>
		root.render(
			createElement(PaneEditor, {
				leaf: {
					type: "pane",
					paneId: "pane",
					documentId: "doc" as Id<"documents">,
					mode: studio.mode as Mode,
					viewState: { selection: null, scrollTop: 0 },
				},
				isActive: true,
				onFocus: noop,
				onOpenSwitcher: noop,
				onCreate: noop,
				onCompareDraft: noop,
				canClose: false,
				onClose: noop,
			}),
		);
	await act(async () => studio.show());
	await settle();
});

afterEach(async () => {
	await act(async () => root.unmount());
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

const settle = () =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 90));
	});

async function answer(name: string, result: keyof Load) {
	studio.loads[name]?.at(-1)?.[result]();
	await settle();
}

async function switchTo(mode: Mode) {
	await act(async () => {
		window.dispatchEvent(
			new CustomEvent(SWITCH_MODE_EVENT, { detail: { mode } }),
		);
	});
}

describe("a view whose code is still loading", () => {
	it("keeps the writer in the current editor, and brings every word along", async () => {
		await answer("rich", "finish");
		expect(studio.rich?.text).toBe("Saved.\n");

		await switchTo("raw");
		expect(studio.mode).toBe("rich");
		Object.assign(studio.rich ?? {}, {
			text: "Saved. Typed while it loads.\n",
		});
		await answer("raw", "finish");

		expect(studio.mode).toBe("raw");
		expect(studio.raw?.text).toBe("Saved. Typed while it loads.\n");
	});

	it("opens find once the source editor it was asked for is there", async () => {
		await answer("rich", "finish");
		await switchTo("raw");
		act(() => dispatchOpenSearch());
		expect(studio.searches).toBe(0);
		await answer("raw", "finish");
		expect(studio.searches).toBe(1);
	});

	it("stays where it is when the load fails, and loads on the next try", async () => {
		await answer("rich", "finish");
		await switchTo("raw");
		await answer("raw", "fail");
		expect(studio.mode).toBe("rich");
		expect(studio.toasts).toHaveLength(1);

		await switchTo("raw");
		await answer("raw", "finish");
		expect(studio.mode).toBe("raw");
		expect(studio.raw?.text).toBe("Saved.\n");
	});

	it("shows the saved text after the first editor failed and the writer tried again", async () => {
		await answer("rich", "fail");
		expect(document.querySelector("[role=alert]")).not.toBeNull();

		await act(async () =>
			document
				.querySelector("button[data-slot=button]")
				?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
		);
		await answer("rich", "finish");
		expect(studio.rich?.text).toBe("Saved.\n");
	});

	it("never opens blank when the writer leaves for another view before the first loads", async () => {
		await switchTo("raw");
		await answer("raw", "finish");
		expect(studio.mode).toBe("raw");
		expect(studio.raw?.text).toBe("Saved.\n");
	});
});
