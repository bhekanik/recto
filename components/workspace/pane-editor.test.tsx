import { act, createElement, forwardRef, useImperativeHandle } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const pane = vi.hoisted(() => ({
	seeds: [] as string[],
	sync: {
		markdown: "- one\n",
		projectionGeneration: "g1",
		handleEditorChange: () => {},
	},
}));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ getToken: vi.fn() }) }));
vi.mock("convex/react", () => ({ useQuery: () => [] }));
vi.mock("@/lib/lint/use-prose-lint", () => ({
	useProseLint: () => ({ docIssues: [], bodyIssues: [], count: 0 }),
}));
vi.mock("@/lib/studio/settings-context", () => ({
	useStudioSettingsContext: () => ({}),
}));
vi.mock("@/lib/editor/preview", () => ({ PreviewPane: () => null }));
vi.mock("@/lib/editor/codemirror", () => ({
	CodeMirrorEditor: () => null,
	SEARCH_EVENT: "search",
}));
vi.mock("@/lib/workspace/workspace-context", () => {
	const registry = {
		acquire: () => {},
		release: () => {},
		registerPane: () => {},
		unregisterPane: () => {},
		setBridge: () => {},
		wireBridge: () => true,
	};
	const workspace = {
		actions: { setPaneViewState: () => {}, setPaneMode: () => {} },
		registry,
		getDocumentHistory: () => null,
	};
	return {
		useWorkspace: () => workspace,
		useBridgeSession: () => null,
		useDocumentSyncFor: () => pane.sync,
	};
});
vi.mock("@/lib/editor/milkdown", () => ({
	MilkdownEditor: forwardRef((_props, ref) => {
		useImperativeHandle(ref, () => ({
			seed: (markdown: string) => pane.seeds.push(markdown),
			getCanonicalMarkdown: () => "* another form\n",
			getRootElement: () => null,
			isFocused: () => false,
			focus: () => {},
			importCaret: () => {},
			setMeta: () => {},
			setLintIssues: () => {},
			setCommentHighlights: () => {},
			setWritingMarks: () => {},
			setLabMarks: () => {},
		}));
		return null;
	}),
}));

const { PaneEditor } = await import("./pane-editor");

let root: Root;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(() => {
	pane.seeds = [];
	pane.sync = { ...pane.sync, markdown: "- one\n", projectionGeneration: "g1" };
	root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
	await act(async () => root.unmount());
	document.body.replaceChildren();
});

async function show(isActive: boolean) {
	await act(async () => {
		root.render(
			createElement(PaneEditor, {
				leaf: {
					kind: "leaf",
					paneId: "p",
					documentId: "d",
					mode: "rich",
					viewState: { selection: null, scrollTop: 0 },
				},
				isActive,
				onFocus: () => {},
				onOpenSwitcher: () => {},
				onCreate: () => {},
				canClose: false,
				onClose: () => {},
			} as unknown as Parameters<typeof PaneEditor>[0]),
		);
	});
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 200));
	});
}

function publish(markdown: string, projectionGeneration: string) {
	pane.sync = { ...pane.sync, markdown, projectionGeneration };
}

it("seeds an active pane once, whatever text the editor reads back", async () => {
	await show(true);
	expect(pane.seeds).toEqual(["- one\n"]);
	publish("- one, older than the live text\n", "g2");
	await show(true);
	await show(false);
	expect(pane.seeds).toEqual(["- one\n"]);
});

it("shows each later projection once in a pane that is not active", async () => {
	await show(false);
	publish("- two\n", "g2");
	await show(false);
	pane.sync = { ...pane.sync };
	await show(false);
	expect(pane.seeds).toEqual(["- one\n", "- two\n"]);
});
