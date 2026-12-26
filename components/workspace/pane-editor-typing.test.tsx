import {
	act,
	createElement,
	forwardRef,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import type { Mode } from "@/lib/modes/types";
import type { PaneLeaf } from "@/lib/workspace/types";

type FakeEditor = { text: string; isReady: boolean; type(text: string): void };

const studio = vi.hoisted(() => ({
	editor: null as FakeEditor | null,
	isEditorReady: true,
	reported: [] as string[],
	reportedText: [] as (string | undefined)[],
	saved: [] as string[],
	markedText: [] as string[],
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
vi.mock("@/lib/editor/preview", () => ({ PreviewPane: () => null }));
vi.mock("@/lib/editor/codemirror/editor", () => ({
	CodeMirrorEditor: () => null,
}));
vi.mock("@/lib/workspace/workspace-context", async () => {
	const { DocumentModelRegistry } = await import(
		"@/lib/workspace/document-registry"
	);
	const workspace = {
		workspace: { activePaneId: "pane" },
		actions: { setPaneViewState: () => {}, setPaneMode: () => {} },
		registry: new DocumentModelRegistry(),
		getDocumentHistory: () => null,
	};
	const syncFor = (documentId: string) => ({
		markdown: `Saved text of ${documentId}.`,
		projectionGeneration: "g1",
		handleEditorChange: (change?: { handle?: EditorHandle | null }) => {
			studio.reported.push(documentId);
			studio.reportedText.push(change?.handle?.getCanonicalMarkdown());
		},
		flushHistory: () => {},
		flushMarkdown: async () => {
			studio.saved.push(documentId);
		},
	});
	const syncs = new Map<string, ReturnType<typeof syncFor>>();
	return {
		useWorkspace: () => workspace,
		useBridgeSession: () => null,
		useDocumentSyncFor: (documentId: string) => {
			const sync = syncs.get(documentId) ?? syncFor(documentId);
			syncs.set(documentId, sync);
			return sync;
		},
	};
});
vi.mock("@/lib/editor/milkdown", () => ({
	MilkdownEditor: forwardRef(function FakeMilkdown(
		{ onChange }: { onChange: () => void },
		ref,
	) {
		const onChangeRef = useRef(onChange);
		onChangeRef.current = onChange;
		const isUnreported = useRef(false);
		const editor = useRef<FakeEditor>({
			text: "",
			isReady: studio.isEditorReady,
			type(text) {
				editor.current.text = text;
				isUnreported.current = true;
				setTimeout(report, 200);
			},
		});
		const report = () => {
			if (!isUnreported.current) return;
			isUnreported.current = false;
			onChangeRef.current();
		};
		// biome-ignore lint/correctness/useExhaustiveDependencies: reports once, on unmount
		useLayoutEffect(() => () => report(), []);
		useEffect(() => {
			studio.editor = editor.current;
		}, []);
		useImperativeHandle(ref, () => ({
			seed: (markdown: string) => {
				if (editor.current.isReady) editor.current.text = markdown;
			},
			getCanonicalMarkdown: () => editor.current.text,
			getPmView: () => null,
			getParser: () => null,
			reportLastEdit: report,
			hasUnreportedEdit: () => isUnreported.current,
			getRootElement: () => null,
			isFocused: () => true,
			exportCaret: () => ({ offset: 0, anchor: 0, head: 0 }),
			importCaret: () => {},
			focus: () => {},
			setMeta: () => {},
			setCommentHighlights: () => {},
			setWritingMarks: () => {
				studio.markedText.push(editor.current.text);
			},
			setLabMarks: () => {},
		}));
		return null;
	}),
}));

const { PaneEditor } = await import("./pane-editor");
await (await import("@/lib/editor/load")).loadEditors();
const { SWITCH_MODE_EVENT } = await import("@/lib/events");

describe("typing in a pane", () => {
	let root: Root;

	beforeEach(() => {
		vi.useFakeTimers();
		Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
		studio.isEditorReady = true;
		studio.reported = [];
		studio.reportedText = [];
		studio.saved = [];
		studio.markedText = [];
		root = createRoot(document.body.appendChild(document.createElement("div")));
	});

	afterEach(() => {
		act(() => root.unmount());
		document.body.replaceChildren();
		vi.useRealTimers();
	});

	function show(documentId: string, mode: Mode = "rich", isActive = true) {
		const leaf: PaneLeaf = {
			type: "pane",
			paneId: "pane",
			documentId: documentId as Id<"documents">,
			mode,
			viewState: { selection: null, scrollTop: 0 },
		};
		const noop = () => {};
		act(() =>
			root.render(
				createElement(PaneEditor, {
					leaf,
					isActive,
					onFocus: noop,
					onOpenSwitcher: noop,
					onCreate: noop,
					onCompareDraft: noop,
					canClose: false,
					onClose: noop,
				}),
			),
		);
	}

	const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

	it("is never replaced by the saved text the pane opens with", async () => {
		studio.isEditorReady = false;
		show("a");
		await wait(60);
		expect(studio.editor?.text).toBe("");

		if (studio.editor) studio.editor.isReady = true;
		studio.editor?.type("Typed first.");
		await wait(500);
		expect(studio.editor?.text).toBe("Typed first.");
	});

	it("belongs to the document it was typed in when the pane switches at once", async () => {
		show("a");
		await wait(500);
		studio.editor?.type("Last words in a.");
		show("b");
		await wait(500);

		expect(studio.reported).toEqual(["a"]);
		expect(studio.editor?.text).toBe("Saved text of b.");
	});

	it("is reported at once, with its own text, when the writer moves to another pane", async () => {
		show("a");
		await wait(500);
		studio.editor?.type("Last words in this pane.");
		show("a", "rich", false);
		expect(studio.reportedText).toEqual(["Last words in this pane."]);
	});

	it("gets its ghosts and alternatives once the writer pauses", async () => {
		show("a");
		await wait(100);
		studio.editor?.type("Still typing.");
		await wait(150);
		expect(studio.markedText).toEqual([]);
		await wait(200);
		expect(studio.markedText).toEqual(["Still typing."]);
	});

	it("is not overwritten by the older text of a preview the writer leaves", async () => {
		show("a", "preview");
		await wait(500);
		act(() => {
			window.dispatchEvent(
				new CustomEvent(SWITCH_MODE_EVENT, { detail: { mode: "rich" } }),
			);
		});
		expect(studio.saved).toEqual([]);
	});
});
