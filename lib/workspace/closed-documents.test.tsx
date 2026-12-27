import { getFunctionName } from "convex/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import { asQueryResult } from "@/lib/live-query/fake-server";
import { createMemoryStorage } from "@/lib/sync/memory-storage";

type Query = Parameters<typeof getFunctionName>[0];
type Doc = Record<string, unknown>;

const ESSAY = "essay" as Id<"documents">;
const NOTES = "notes" as Id<"documents">;
const server = vi.hoisted(() => ({
	docs: {} as Record<string, unknown>,
	nodes: {} as Record<string, unknown[]>,
	answers: [] as (() => void)[],
	workspace: null as unknown,
}));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "owner" }) }));
vi.mock("convex/react", () => ({
	useConvex: () => null,
	useQueries: (
		requests: Record<
			string,
			{ query: Query; args: { documentId: string; after?: number } }
		>,
	) =>
		Object.fromEntries(
			Object.entries(requests).map(([key, { query, args }]) => [
				key,
				getFunctionName(query) === "docNodes:newestPosition"
					? 0
					: { nodes: server.nodes[args.documentId], next: null },
			]),
		),
	useQuery_experimental: ({
		query,
		args,
	}: {
		query: Query;
		args: "skip" | { documentId?: string };
	}) => {
		if (args === "skip") return asQueryResult(undefined);
		const id = args.documentId ?? "";
		const answers = {
			"workspaces:getForDevice": server.workspace,
			"documents:list": Object.values(server.docs),
			"documents:get": server.docs[id],
			"docNodes:listSince": server.nodes[id],
			"versions:list": [],
			"review:documentShareState": null,
			"review:listSharedWithMe": [],
		} as Record<string, unknown>;
		return asQueryResult(answers[getFunctionName(query)]);
	},
	useMutation: (mutation: Query) => {
		const name = getFunctionName(mutation);
		return (args: { node?: { nodeId: string } }) =>
			new Promise((resolve, reject) => {
				if (name === "docNodes:ensureRoot") return reject(new Error("offline"));
				server.answers.push(() =>
					resolve(
						name === "documents:commitEdit"
							? {
									committed: true,
									headNodeId: args.node?.nodeId,
									updatedAt: 2_000,
									pointerRevision: 2,
								}
							: { updatedAt: 2_000, stale: false, headMoved: false },
					),
				);
			});
	},
}));

const { WorkspaceProvider, useWorkspace } = await import("./workspace-context");

let root: Root;
let context: ReturnType<typeof useWorkspace>;
let text: string;
let canRetryOpen: boolean;
let publishes: Set<unknown>;

const wait = (ms: number) =>
	act(() => new Promise((resolve) => setTimeout(resolve, ms)));

function addDocument(id: string): Doc {
	const markdown = `Text of ${id}.\n`;
	server.nodes[id] = [
		{
			nodeId: `root-${id}`,
			parentNodeId: null,
			patch: JSON.stringify({ from: 0, to: 0, insert: markdown }),
			snapshot: markdown,
			selection: null,
			origin: "server",
			createdAt: 1,
		},
	];
	const doc = {
		_id: id,
		markdown,
		currentNodeId: `root-${id}`,
		markdownHeadNodeId: `root-${id}`,
		updatedAt: 1_000,
		pointerRevision: 1,
	};
	server.docs[id] = doc;
	return doc;
}

async function open(id: Id<"documents">) {
	act(() => context.actions.setPaneDocument("pane", id));
	context.registry.acquire(id);
	const editor = {
		seed: (markdown: string) => {
			text = markdown;
		},
		getCanonicalMarkdown: () => text,
		exportCaret: () => ({ offset: 0, anchor: 0, head: 0 }),
		importCaret: () => {},
		isFocused: () => true,
	} as unknown as EditorHandle;
	context.registry.registerPane(id, {
		paneId: "pane",
		mode: "raw",
		richRef: { current: null },
		cmRef: { current: editor as never },
	});
	await wait(150);
}

function type(id: Id<"documents">, next: string) {
	text = next;
	act(() => context.getDocumentSync(id)?.handleEditorChange());
}

beforeEach(async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("localStorage", createMemoryStorage());
	server.answers = [];
	publishes = new Set();
	addDocument(ESSAY);
	addDocument(NOTES);
	server.workspace = {
		json: JSON.stringify({
			paneTree: JSON.stringify({
				type: "pane",
				paneId: "pane",
				documentId: ESSAY,
				mode: "raw",
				viewState: { selection: null, scrollTop: 0 },
			}),
			activePaneId: "pane",
			perPaneViewState: "{}",
		}),
	};
	function Inside() {
		context = useWorkspace();
		publishes.add(context.getDocumentHistory);
		canRetryOpen = context.getDocumentSync(NOTES)?.retryOpen != null;
		return null;
	}
	root = createRoot(document.createElement("div"));
	await act(async () => {
		root.render(
			<WorkspaceProvider enabled>
				<Inside />
			</WorkspaceProvider>,
		);
	});
	await open(ESSAY);
});

afterEach(() => {
	act(() => root.unmount());
	vi.unstubAllGlobals();
});

it("lets go of a closed document once its unsaved words are stored", async () => {
	type(ESSAY, "Text of essay, and more.\n");
	expect(context.getDocumentHistory(ESSAY)).not.toBeNull();
	await open(NOTES);
	const stored = Array.from({ length: localStorage.length }, (_, index) =>
		localStorage.getItem(localStorage.key(index) ?? ""),
	);
	expect(stored.join()).toContain("and more");
	expect(context.getDocumentSync(ESSAY)).toBeNull();
	expect(context.getDocumentHistory(ESSAY)).toBeNull();
	expect(context.getDocumentSync(NOTES)?.markdown).toBe("Text of notes.\n");
});

it("tells Assist when the server has answered the last edit", async () => {
	const shown = () => context.getDocumentHistory(ESSAY);
	type(ESSAY, "Text of essay, and more.\n");
	act(() => {
		shown()?.flush();
		expect(shown()?.hasQueuedWrites()).toBe(true);
	});
	await wait(20);
	expect(shown()?.hasPendingWrites).toBe(true);

	for (const answer of server.answers.splice(0)) answer();
	await wait(20);
	expect(shown()?.hasPendingWrites).toBe(false);
	expect(shown()?.hasQueuedWrites()).toBe(false);
});

it("holds a closed document until words it could not store reach the server", async () => {
	localStorage.setItem = () => {
		throw new DOMException("full", "QuotaExceededError");
	};
	type(ESSAY, "Text of essay, and more.\n");
	await open(NOTES);
	expect(context.getDocumentSync(ESSAY)).not.toBeNull();

	for (let round = 0; round < 4; round++) {
		for (const answer of server.answers.splice(0)) answer();
		await wait(20);
	}
	act(() => context.actions.setPaneDocument("pane", null));
	expect(context.getDocumentSync(ESSAY)).toBeNull();
});

it("tells the panes when a document could not be opened", async () => {
	vi.useFakeTimers();
	onTestFinished(() => void vi.useRealTimers());
	server.nodes[NOTES] = [];
	act(() => context.actions.setPaneDocument("pane", NOTES));
	act(() => void context.registry.acquire(NOTES));
	for (let step = 0; step < 10; step++) {
		await act(() => vi.advanceTimersByTimeAsync(500));
	}
	expect(canRetryOpen).toBe(true);
});

it("shows History again when an edit gets its text, and not for each letter or answer", async () => {
	const shown = () => context.getDocumentHistory(ESSAY);
	const countPublishes = async (change: () => void) => {
		publishes.clear();
		publishes.add(context.getDocumentHistory);
		change();
		await wait(20);
		return publishes.size - 1;
	};
	const refresh = () =>
		act(() => context.actions.setPaneDocument("pane", ESSAY));

	const letters = await countPublishes(() => {
		for (const more of ["a", "an", "and", "and m", "and mo", "and mor"]) {
			type(ESSAY, `Text of essay, ${more}\n`);
			refresh();
		}
	});
	expect(letters).toBe(0);

	const commit = await countPublishes(() => act(() => shown()?.flush()));
	const sent = shown()?.nodes.at(-1);
	expect(sent).toMatchObject({ parentNodeId: "root-essay" });
	const answer = await countPublishes(() => {
		server.nodes[ESSAY] = [
			...(server.nodes[ESSAY] ?? []),
			{ ...sent, storedAt: 2 },
		];
		for (const answer of server.answers.splice(0)) answer();
	});
	expect([commit, answer]).toEqual([1, 1]);
	expect(await countPublishes(refresh)).toBe(0);

	const text = await countPublishes(() => {
		server.nodes[ESSAY] = [
			...(server.nodes[ESSAY] ?? []).slice(0, -1),
			{ ...sent, snapshot: "Stored text.\n" },
		];
		refresh();
	});
	expect(text).toBe(1);
	expect(shown()?.nodes.at(-1)?.snapshot).toBe("Stored text.\n");
});
