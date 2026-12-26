import { ConvexProvider } from "convex/react";
import { ConvexError } from "convex/values";
import { act, Component, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { fakeServer } from "@/lib/live-query/fake-server";
import { saveDraft } from "@/lib/sync/draft-buffer";
import { createMemoryStorage } from "@/lib/sync/memory-storage";

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "writer" }) }));

const { WorkspaceProvider, useWorkspace } = await import("./workspace-context");

const ESSAY = "essay" as Id<"documents">;
const SAVED = "Text of essay.\n";
const TIMED_OUT = new Error("Function execution timed out");
const DOCUMENT = {
	_id: ESSAY,
	title: "Essay",
	markdown: SAVED,
	currentNodeId: "root",
	markdownHeadNodeId: "root" as string | undefined,
	updatedAt: 1_000,
	pointerRevision: 1,
};
const HISTORY = {
	nodes: [
		{
			nodeId: "root",
			parentNodeId: null,
			patch: JSON.stringify({ from: 0, to: 0, insert: SAVED }),
			snapshot: SAVED,
			selection: null,
			origin: "server",
			createdAt: 1,
		},
	],
	next: null,
};
const LAYOUT = {
	json: JSON.stringify({
		paneTree: JSON.stringify({
			type: "pane",
			paneId: "pane",
			documentId: ESSAY,
			mode: "rich",
			viewState: { selection: null, scrollTop: 0 },
		}),
		activePaneId: "pane",
		perPaneViewState: "{}",
	}),
};

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let server: ReturnType<typeof fakeServer>;
let context: ReturnType<typeof useWorkspace>;
let pageError: Error | null;
let sent: string[];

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
	return null;
}

async function wait(ms: number) {
	for (let waited = 0; waited < ms; waited += 25)
		await act(async () => {
			await vi.advanceTimersByTimeAsync(25);
		});
}

const push = (name: string, answer: unknown) =>
	act(async () => server.push(name, answer));
const shown = () => {
	const sync = context.getDocumentSync(ESSAY);
	return sync && [sync.markdown, sync.openingMarkdown];
};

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
	await wait(300);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("localStorage", createMemoryStorage());
	vi.spyOn(console, "error").mockImplementation(() => {});
	pageError = null;
	sent = [];
	server = fakeServer({
		"workspaces:getForDevice": LAYOUT,
		"workspaces:get": null,
		"documents:list": [DOCUMENT],
		"documents:get": DOCUMENT,
		"docNodes:newestPosition": 0,
		"docNodes:listRange": undefined,
		"review:listSharedWithMe": [],
		"review:documentShareState": {
			role: "owner",
			shareCount: 0,
			shared: false,
		},
	});
	for (const name of [
		"documents:commitEdit",
		"documents:updateMarkdown",
		"documents:setPointer",
		"docNodes:ensureRoot",
	])
		server.mutations[name] = () => {
			sent.push(name);
			return new Promise(() => {});
		};
});

afterEach(() => {
	act(() => root.unmount());
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("gives the text while the history loads, and saves nothing", async () => {
	await start();
	expect(shown()).toEqual([null, SAVED]);
	await wait(20_000);
	expect(shown()).toEqual([null, SAVED]);

	await push("docNodes:listRange", HISTORY);
	await wait(100);
	expect(shown()).toEqual([SAVED, null]);
	expect(sent).toEqual([]);
});

it("follows what another window saves while the history loads", async () => {
	await start();
	const moved = { ...DOCUMENT, currentNodeId: "next", updatedAt: 2_000 };
	await push("documents:get", moved);
	expect(shown()).toEqual([null, SAVED]);

	const newer = "Text of essay, from another window.\n";
	await push("documents:get", {
		...moved,
		markdown: newer,
		markdownHeadNodeId: "next",
	});
	expect(shown()).toEqual([null, newer]);
});

it("waits for the history when the text is not marked as the head's", async () => {
	server.answers["documents:get"] = {
		...DOCUMENT,
		markdownHeadNodeId: undefined,
	};
	await start();
	expect(shown()).toEqual([null, null]);
});

it("waits for the history when this device holds a draft", async () => {
	const draft = "Text of essay, not sent.\n";
	saveDraft(ESSAY, draft, "unsent", {
		kind: "draft",
		baseNodeIds: ["root"],
		serverHeadNodeIds: ["root"],
	});
	await start();
	expect(shown()).toEqual([null, null]);

	await push("docNodes:listRange", HISTORY);
	await wait(100);
	expect(shown()).toEqual([draft, null]);
});

it("keeps the text and offers another try when the history cannot load", async () => {
	server.answers["docNodes:listRange"] = TIMED_OUT;
	await start();
	expect(context.getDocumentSync(ESSAY)?.retryOpen).toBeNull();
	await wait(11_200);
	expect(pageError).toBeNull();
	expect(shown()).toEqual([null, SAVED]);

	server.answers["docNodes:listRange"] = HISTORY;
	await act(async () => context.getDocumentSync(ESSAY)?.retryOpen?.());
	await wait(500);
	expect(shown()).toEqual([SAVED, null]);
	expect(context.getDocumentSync(ESSAY)?.retryOpen).toBeNull();
});

it.each([
	"documents:get",
	"docNodes:listRange",
])("takes the text away when the server refuses %s", async (name) => {
	await start();
	const refused = new ConvexError({ code: "unauthenticated" });
	await push(name, refused);
	expect(pageError).toBe(refused);
});
