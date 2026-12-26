import { ConvexProvider } from "convex/react";
import { act, forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorChange } from "@/lib/editor/handle";
import { applyPatch } from "@/lib/history/patch";
import { fakeServer } from "@/lib/live-query/fake-server";
import { createMemoryStorage } from "@/lib/sync/memory-storage";
import type { PaneLeaf } from "@/lib/workspace/types";

vi.mock("@clerk/nextjs", () => ({
	useAuth: () => ({ userId: "writer", getToken: vi.fn() }),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ui/toast", () => ({ toast }));
vi.mock("@/lib/proofing/use-writing-check", () => ({
	useWritingCheck: () => ({ needsBrowserSpelling: false }),
}));
vi.mock("@/lib/studio/settings-context", () => ({
	useStudioSettingsContext: () => ({
		smartPaste: false,
		typewriter: false,
		focusDim: false,
		focusDimScope: "sentence",
		focusBlur: false,
	}),
}));
vi.mock("@/lib/studio/use-is-mobile", () => ({
	useIsMobile: () => false,
}));
vi.mock("@/lib/editor/preview", () => ({
	PreviewPane: () => null,
}));

type FakeEditor = {
	text: string;
	isMounted: boolean;
	type(words: string): void;
	hold(words: string): void;
};
const mountedEditors = vi.hoisted((): FakeEditor[] => []);

vi.mock("@/lib/editor/codemirror/editor", () => ({
	CodeMirrorEditor: () => null,
}));
vi.mock("@/lib/editor/milkdown", () => ({
	MilkdownEditor: forwardRef(function FakeMilkdown(
		{ onChange }: { onChange: (change: EditorChange) => void },
		ref,
	) {
		const onChangeRef = useRef(onChange);
		onChangeRef.current = onChange;
		const isHeld = useRef(false);
		const report = () => {
			if (isHeld.current) onChangeRef.current({});
			isHeld.current = false;
		};
		const editor = useRef<FakeEditor>({
			text: "",
			isMounted: true,
			type(words) {
				editor.current.hold(words);
				report();
			},
			hold(words) {
				editor.current.text += words;
				isHeld.current = true;
			},
		});
		useEffect(() => {
			const { current } = editor;
			mountedEditors.push(current);
			return () => {
				current.isMounted = false;
			};
		}, []);
		useImperativeHandle(ref, () => ({
			seed: (markdown: string) => {
				editor.current.text = markdown;
			},
			getCanonicalMarkdown: () => editor.current.text,
			reportLastEdit: report,
			hasUnreportedEdit: () => isHeld.current,
			getPmView: () => null,
			getParser: () => null,
			getRootElement: () => null,
			isFocused: () => true,
			focus: () => {},
			exportCaret: () => ({ offset: 0, anchor: 0, head: 0 }),
			importCaret: () => {},
			setMeta: () => {},
			setCommentHighlights: () => {},
			setWritingMarks: () => {},
			setLabMarks: () => {},
		}));
		return null;
	}),
}));

const { loadEditors } = await import("@/lib/editor/load");
await loadEditors();
const { WorkspaceProvider, useWorkspace } = await import(
	"@/lib/workspace/workspace-context"
);
const { RenderPaneNode } = await import("./render-pane-node");

const ESSAY = "essay" as Id<"documents">;
const NOTES = "notes" as Id<"documents">;
const SHARED = "shared" as Id<"documents">;
const TIMED_OUT = new Error("Function execution timed out");

function documentOf(id: string) {
	return {
		_id: id,
		title: id,
		markdown: `Text of ${id}.\n`,
		currentNodeId: `root-${id}`,
		markdownHeadNodeId: `root-${id}`,
		updatedAt: 1_000,
		pointerRevision: 1,
	};
}

function historyOf(id: string) {
	const markdown = `Text of ${id}.\n`;
	return {
		nodes: [
			{
				nodeId: `root-${id}`,
				parentNodeId: null,
				patch: JSON.stringify({ from: 0, to: 0, insert: markdown }),
				snapshot: markdown,
				selection: null,
				origin: "server",
				createdAt: 1,
			},
		],
		next: null,
	};
}

function pane(id: Id<"documents">): PaneLeaf {
	return {
		type: "pane",
		paneId: `stored-pane-${id}`,
		documentId: id,
		mode: "rich",
		viewState: { selection: null, scrollTop: 0 },
	};
}

function layoutOf(...ids: Id<"documents">[]) {
	const [first = ESSAY] = ids;
	return {
		json: JSON.stringify({
			paneTree: JSON.stringify(
				ids.length === 1
					? pane(first)
					: {
							type: "split",
							splitId: "split-stored",
							direction: "horizontal",
							sizes: [50, 50],
							children: ids.map((id) => pane(id)),
						},
			),
			activePaneId: `stored-pane-${first}`,
			perPaneViewState: "{}",
		}),
	};
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let server: ReturnType<typeof fakeServer>;
let context: ReturnType<typeof useWorkspace>;
let saved: string[];

function Harness() {
	context = useWorkspace();
	return context.workspace ? (
		<RenderPaneNode
			node={context.workspace.paneTree}
			onOpenSwitcher={() => {}}
			onCreate={() => {}}
			onCompareDraft={() => {}}
		/>
	) : null;
}
async function wait(ms: number) {
	for (let waited = 0; waited < ms; waited += 25) {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(25);
		});
	}
}

beforeEach(async () => {
	vi.useFakeTimers();
	vi.stubGlobal("localStorage", createMemoryStorage());
	saved = [];
	mountedEditors.length = 0;
	const isShared = ({ documentId }: { documentId: string }) =>
		documentId === SHARED;
	server = fakeServer({
		"documents:list": [ESSAY, NOTES].map(documentOf),
		"review:listSharedWithMe": [
			{ _id: SHARED, title: "Shared", role: "suggester" },
		],
		"workspaces:getForDevice": TIMED_OUT,
		"review:documentShareState": (args: { documentId: string }) =>
			isShared(args)
				? { role: "suggester", shareCount: 1, shared: true }
				: { role: "owner", shareCount: 0, shared: false },
		"review:getReviewerDocument": {
			title: "Shared",
			markdown: "Text of shared.\n",
			baseNodeId: "base",
			suggestions: null,
		},
		"documents:get": (args: { documentId: string }) =>
			documentOf(args.documentId),
		"docNodes:newestPosition": 1,
		"docNodes:listRange": (args: { documentId: string }) =>
			historyOf(args.documentId),
	});
	server.mutations["documents:commitEdit"] = async ({ markdown }) => {
		saved.push(String(markdown));
		return { committed: true, updatedAt: 2_000, pointerRevision: 2 };
	};
	server.mutations["review:reviewerAppend"] = async ({ nodeId, patch }) => {
		const before = saved.at(-1) ?? `Text of ${SHARED}.\n`;
		saved.push(applyPatch(before, String(patch)));
		return { nodeId, branchId: "branch" };
	};
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () =>
		root.render(
			<ConvexProvider client={server.client}>
				<WorkspaceProvider enabled>
					<Harness />
				</WorkspaceProvider>
			</ConvexProvider>,
		),
	);
	await wait(11_200);
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.replaceChildren();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it.each([
	["an owner's words", ESSAY, "type"],
	["an owner's last words, not reported by the editor yet", ESSAY, "hold"],
	["a reviewer's words", SHARED, "type"],
] as const)("keeps %s when the stored layout arrives before they are saved", async (_, id, enter) => {
	const paneId = context.workspace?.activePaneId ?? "";
	act(() => context.actions.setPaneDocument(paneId, id, "automatic"));
	await wait(250);
	const editor = mountedEditors.at(-1);
	expect(editor?.text).toBe(`Text of ${id}.\n`);

	act(() => editor?.[enter](" First words"));
	await wait(100);
	expect(saved).toEqual([]);
	await act(async () =>
		server.push("workspaces:getForDevice", layoutOf(NOTES, ESSAY)),
	);
	await wait(100);
	act(() => editor?.type(" and more"));
	await wait(2_000);

	const text = `Text of ${id}.\n First words and more`;
	expect(mountedEditors).toEqual([editor]);
	expect(editor?.isMounted).toBe(true);
	expect(editor?.text).toBe(text);
	expect(saved.at(-1)?.trim()).toBe(text);
});
