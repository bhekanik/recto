import { ConvexProvider } from "convex/react";
import { ConvexError } from "convex/values";
import { act, Component, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import { fakeServer } from "@/lib/live-query/fake-server";
import { createMemoryStorage } from "@/lib/sync/memory-storage";
import { openDocumentIdsFromTree } from "./queries";
import type { PaneLeaf } from "./types";

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "writer" }) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ui/toast", () => ({ toast }));

const { WorkspaceProvider, useWorkspace } = await import("./workspace-context");
const { useCommentHighlights } = await import(
	"@/lib/studio/use-comment-highlights"
);

const ESSAY = "essay" as Id<"documents">;
const NOTES = "notes" as Id<"documents">;
const TIMED_OUT = new Error("Function execution timed out");
const OWNER = { role: "owner", shareCount: 0, shared: false };
type ById = { documentId: string };

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let server: ReturnType<typeof fakeServer>;
let context: ReturnType<typeof useWorkspace>;
let pageError: Error | null;
let texts: Record<string, string>;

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
		paneId: `pane-${id}`,
		documentId: id,
		mode: "raw",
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
							splitId: "split",
							direction: "horizontal",
							sizes: [50, 50],
							children: ids.map(pane),
						},
			),
			activePaneId: `pane-${first}`,
			perPaneViewState: "{}",
		}),
	};
}

class ErrorPage extends Component<{ children: ReactNode }> {
	state = { hasFailed: false };
	static getDerivedStateFromError(error: Error) {
		pageError = error;
		return { hasFailed: true };
	}
	render() {
		return this.state.hasFailed ? null : this.props.children;
	}
}

function Studio() {
	context = useWorkspace();
	const activeDocId = context.workspace ? ESSAY : null;
	useCommentHighlights({
		activeDocId,
		workspace: context.workspace,
		registry: context.registry,
		activeMode: "raw",
		canComment: true,
		getActiveMarkdown: () => texts[ESSAY] ?? "",
		syncedMarkdown: "",
		openComments: () => {},
	});
	return null;
}

async function wait(ms: number) {
	const step = 25;
	for (let waited = 0; waited < ms; waited += step) {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(step);
		});
	}
}
const push = (name: string, answer: unknown) =>
	act(async () => server.push(name, answer));
const syncOf = (id: Id<"documents">) => context.getDocumentSync(id);
const openIds = () =>
	context.workspace ? openDocumentIdsFromTree(context.workspace.paneTree) : [];

async function start() {
	root = createRoot(document.createElement("div"));
	await act(async () =>
		root.render(
			<ConvexProvider client={server.client}>
				<ErrorPage>
					<WorkspaceProvider enabled>
						<Studio />
					</WorkspaceProvider>
				</ErrorPage>
			</ConvexProvider>,
		),
	);
	await mountEditors();
}

async function mountEditors() {
	for (const id of openIds()) {
		texts[id] ??= "";
		context.registry.acquire(id);
		const editor = {
			seed: (markdown: string) => {
				texts[id] = markdown;
			},
			getCanonicalMarkdown: () => texts[id] ?? "",
			exportCaret: () => ({ offset: 0, anchor: 0, head: 0 }),
			importCaret: () => {},
			isFocused: () => true,
		} as unknown as EditorHandle;
		context.registry.registerPane(id, {
			paneId: `pane-${id}`,
			mode: "raw",
			richRef: { current: null },
			cmRef: { current: editor as never },
		});
	}
	await wait(200);
}

function type(id: Id<"documents">, text: string) {
	texts[id] = text;
	act(() => syncOf(id)?.handleEditorChange());
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("localStorage", createMemoryStorage());
	vi.spyOn(console, "error").mockImplementation(() => {});
	toast.mockReset();
	pageError = null;
	texts = {};
	server = fakeServer({
		"workspaces:getForDevice": layoutOf(ESSAY),
		"workspaces:get": null,
		"documents:list": [documentOf(ESSAY), documentOf(NOTES)],
		"documents:get": ({ documentId }: ById) => documentOf(documentId),
		"docNodes:newestPosition": 0,
		"docNodes:listRange": ({ documentId }: ById) => historyOf(documentId),
		"review:listSharedWithMe": [],
		"review:documentShareState": OWNER,
		"review:listComments": [],
	});
});

afterEach(() => {
	act(() => root.unmount());
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("a query that fails while a document is open", () => {
	it.each([
		"review:documentShareState",
		"review:listComments",
		"documents:list",
		"documents:get",
		"docNodes:listRange",
		"review:listSharedWithMe",
		"workspaces:getForDevice",
	])("%s leaves the text and what is typed after it alone", async (name) => {
		await start();
		expect(syncOf(ESSAY)?.markdown).toBe("Text of essay.\n");
		const answer = server.answers[name];
		await push(name, TIMED_OUT);
		expect(pageError).toBeNull();

		type(ESSAY, "Text of essay, and more.\n");
		await wait(100);
		expect(texts[ESSAY]).toBe("Text of essay, and more.\n");
		expect(openIds()).toEqual([ESSAY]);

		server.answers[name] = answer;
		await wait(1_100);
		expect(pageError).toBeNull();
		expect(texts[ESSAY]).toBe("Text of essay, and more.\n");
	});
});

describe("a query that fails before it ever answered", () => {
	const commits: string[] = [];
	beforeEach(() => {
		commits.length = 0;
		for (const name of ["documents:commitEdit", "documents:updateMarkdown"]) {
			server.mutations[name] = () => {
				commits.push(name);
				return new Promise(() => {});
			};
		}
	});

	it("opens the owner's text when the sharing state is not known", async () => {
		server.answers["review:documentShareState"] = TIMED_OUT;
		await start();
		expect(syncOf(ESSAY)).toMatchObject({
			markdown: "Text of essay.\n",
			share: null,
		});
	});

	it("opens a shared text as a reviewer, never on the owner's path", async () => {
		server.answers["review:documentShareState"] = TIMED_OUT;
		server.answers["documents:list"] = [];
		server.answers["documents:get"] = null;
		server.answers["review:listSharedWithMe"] = [
			{ ...documentOf(ESSAY), role: "suggester" },
		];
		server.answers["review:getReviewerDocument"] = {
			title: "Essay",
			markdown: "Text of essay.\n",
			baseNodeId: "root-essay",
			suggestions: null,
		};
		await start();
		expect(syncOf(ESSAY)).toMatchObject({
			markdown: "Text of essay.\n",
			share: { hasEnded: false },
		});
		type(ESSAY, "Text of essay, and more.\n");
		act(() => syncOf(ESSAY)?.flushHistory());
		await wait(5_000);
		expect(commits).toEqual([]);

		await push("review:documentShareState", null);
		expect(syncOf(ESSAY)?.share?.hasEnded).toBe(true);
	});

	it("opens the stored panes without the lists, and closes a lost document when they load", async () => {
		server.answers["workspaces:getForDevice"] = layoutOf(ESSAY, NOTES);
		server.answers["documents:list"] = TIMED_OUT;
		await start();
		expect(openIds()).toEqual([ESSAY, NOTES]);
		expect(syncOf(ESSAY)?.markdown).toBe("Text of essay.\n");

		server.answers["documents:list"] = [documentOf(ESSAY)];
		await wait(1_100);
		expect(openIds()).toEqual([ESSAY]);
	});

	it("starts with an empty pane when the layout stays unread, and does not save over it", async () => {
		const save = vi.fn(async () => ({ updatedAt: 1 }));
		server.mutations["workspaces:saveForDevice"] = save;
		server.answers["workspaces:getForDevice"] = TIMED_OUT;
		await start();
		expect(context.loading).toBe(true);
		await wait(3_100);
		expect(context.loading).toBe(false);

		const paneId = context.workspace?.activePaneId ?? "";
		act(() => context.actions.setPaneDocument(paneId, ESSAY));
		await wait(600);
		expect(openIds()).toEqual([ESSAY]);
		expect(save).not.toHaveBeenCalled();
		expect(localStorage.getItem("recto:unsaved-layout:writer")).toBeNull();
	});

	it.each([
		"documents:get",
		"docNodes:listRange",
	])("%s shows the error page when the only text cannot load", async (name) => {
		server.answers[name] = TIMED_OUT;
		await start();
		expect(pageError).toBeNull();
		await wait(3_100);
		expect(pageError?.message).toBe(TIMED_OUT.message);
	});

	it.each([
		"documents:get",
		"docNodes:listRange",
	])("%s of one pane leaves the text in the other pane, and recovers", async (name) => {
		const answer = server.answers[name] as (args: ById) => unknown;
		server.answers["workspaces:getForDevice"] = layoutOf(ESSAY, NOTES);
		server.answers[name] = (args: ById) =>
			args.documentId === NOTES ? TIMED_OUT : answer(args);
		await start();
		type(ESSAY, "Text of essay, and more.\n");
		await wait(3_100);
		expect(pageError).toBeNull();
		expect(texts[ESSAY]).toBe("Text of essay, and more.\n");
		expect(syncOf(NOTES)?.markdown).toBeNull();

		server.answers[name] = answer;
		await act(async () => syncOf(NOTES)?.retryOpen?.());
		await wait(500);
		expect(syncOf(NOTES)).toMatchObject({
			markdown: "Text of notes.\n",
			retryOpen: null,
		});
	});
});

it("gives up the text when the server refuses it to this person", async () => {
	await start();
	const refused = new ConvexError({ code: "unauthenticated" });
	await push("documents:get", refused);
	expect(pageError).toBe(refused);
});
