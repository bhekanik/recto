import { getFunctionName, makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { act, createElement, useCallback, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { createDraft, limitedBackend, OWNER } from "@/convex/backend.testing";
import { materialize as materializeOnServer } from "@/convex/history";
import type { EditorHandle } from "@/lib/editor/handle";
import { TextSnapshot } from "@/lib/editor/text-snapshot";
import { normalizeMarkdown } from "@/lib/markdown";
import { loadDraft, saveDraft } from "@/lib/sync/draft-buffer";
import { displaySyncStatus } from "@/lib/sync/sync-indicator";
import { readTextFacts } from "@/lib/sync/text-facts";
import type { SyncStatus } from "@/lib/sync/use-document-sync";

import type {
	DocumentHistory,
	HistoryController,
	HistoryNode,
} from "./use-document-history";

// ---------------------------------------------------------------------------
// convex/react stubs. Queries are fed by the harness; mutations record their
// call and hand back a promise the test settles by hand, so the window between
// "this client moved" and "the server confirmed" — where plan 022's race lives
// — stays open for as long as a scenario needs.
// ---------------------------------------------------------------------------
type MutationCall = {
	name: string;
	args: Record<string, unknown>;
	resolve: (result: unknown) => void;
	reject: (error: unknown) => void;
	settled: boolean;
};

const mutationCalls: MutationCall[] = [];
let dagRows: HistoryNode[] | undefined;

// Convex memoizes the function it returns for a given reference. Handing back a
// fresh closure per render would change the identity of every useCallback that
// depends on it, re-firing effects (notably the head-known flush) on every
// render and hiding real dependency bugs.
const mutationFns = new Map<
	string,
	(args: Record<string, unknown>) => Promise<unknown>
>();

// The draft buffer talks to the bare `localStorage` global, which this
// environment does not provide. The tests care whether the draft survives a
// head divergence, so give it somewhere real to live.
const removedKeys: string[] = [];

function installLocalStorage() {
	removedKeys.length = 0;
	const store = new Map<string, string>();
	const shim: Storage = {
		get length() {
			return store.size;
		},
		clear: () => store.clear(),
		getItem: (key) => store.get(key) ?? null,
		key: (index) => [...store.keys()][index] ?? null,
		removeItem: (key) => {
			removedKeys.push(key);
			store.delete(key);
		},
		setItem: (key, value) => {
			store.set(key, value);
		},
	};
	Object.defineProperty(globalThis, "localStorage", {
		value: shim,
		configurable: true,
		writable: true,
	});
}

/** Set while more of the history loads than `dagRows`, the last whole one. */
let isLoadingMore = false;
type Answers = Record<string, unknown>;
const answered = new WeakMap<object, { from: unknown; answers: Answers }>();

function answerQueries(requests: Answers): Answers {
	const from = isLoadingMore ? "loading more" : dagRows;
	const last = answered.get(requests);
	if (last && last.from === from) return last.answers;
	const page = isLoadingMore
		? undefined
		: dagRows && { nodes: dagRows, next: null };
	const answers = Object.fromEntries(
		Object.keys(requests).map((key) => [key, key === "newest" ? 0 : page]),
	);
	answered.set(requests, { from, answers });
	return answers;
}

vi.mock("convex/react", () => ({
	useConvex: () => null,
	useQueries: answerQueries,
	useMutation: (ref: never) => {
		const name = getFunctionName(ref);
		const existing = mutationFns.get(name);
		if (existing) return existing;
		const fn = (args: Record<string, unknown>) => {
			const { promise, resolve, reject } = Promise.withResolvers<unknown>();
			// Nothing else awaits this promise, so an unobserved rejection would
			// surface as a process warning instead of reaching the hook's catch.
			promise.catch(() => {});
			mutationCalls.push({ name, args, resolve, reject, settled: false });
			return promise;
		};
		mutationFns.set(name, fn);
		return fn;
	},
}));

const { decideServerPointer, useDocumentHistory } = await import(
	"./use-document-history"
);
const { useDocumentSync } = await import("@/lib/sync/use-document-sync");

const NAMES = {
	commitEdit: getFunctionName(api.documents.commitEdit),
	updateMarkdown: getFunctionName(api.documents.updateMarkdown),
	updatePointer: getFunctionName(api.documents.updateCurrentNodeId),
	ensureRoot: getFunctionName(api.docNodes.ensureRoot),
	createVersion: getFunctionName(api.versions.create),
	appendNode: getFunctionName(api.docNodes.append),
};

function callsTo(name: string): MutationCall[] {
	return mutationCalls.filter((c) => c.name === name);
}
function lastCallTo(name: string): MutationCall | undefined {
	return mutationCalls.findLast((c) => c.name === name);
}

/** Query state a mutation's result becomes visible alongside. */
type Snapshot = { server?: ServerDoc; dag?: HistoryNode[] };

let renderServer: ((server: ServerDoc) => void) | null = null;

/**
 * Answer the oldest unanswered mutation, whatever function it called.
 *
 * Convex orders ALL of one client's mutations, not just those to the same
 * function, so a per-function queue would let a test express an interleaving the
 * runtime cannot produce. `expectedName` asserts the caller knows which call is
 * actually next.
 *
 * `snapshot` advances the reactive queries BEFORE the promise settles, which is
 * the order Convex guarantees: a mutation's result never arrives before the
 * query results that reflect it.
 */
async function respond(
	expectedName: string,
	result: unknown,
	snapshot?: Snapshot,
): Promise<void> {
	const call = mutationCalls.find((c) => !c.settled);
	if (!call) throw new Error(`no unanswered mutation; wanted ${expectedName}`);
	if (call.name !== expectedName) {
		throw new Error(
			`next unanswered mutation is ${call.name}, not ${expectedName}`,
		);
	}
	call.settled = true;
	if (snapshot?.dag) dagRows = snapshot.dag;
	if (snapshot?.server) renderServer?.(snapshot.server);
	await act(async () => {
		call.resolve(result);
	});
}

const OK_SAVE = { updatedAt: 1_500, stale: false, headMoved: false };

/**
 * Accept the commit at the head of the client's outbox. Commits are sent one
 * at a time — a descendant cannot go out until its parent has landed, or it
 * would chain off a node the server never received — so a test that wants a
 * second commit has to answer the first.
 */
async function ackHeadCommit(
	nodeId: string,
	markdown: string,
	updatedAt: number,
	revision: number,
	dag: HistoryNode[],
): Promise<void> {
	// Answer anything the client sent ahead of the commit; Convex delivers one
	// client's results in order, so those come back first.
	while (mutationCalls.find((c) => !c.settled)?.name === NAMES.updateMarkdown) {
		await respond(NAMES.updateMarkdown, {
			updatedAt,
			stale: false,
			headMoved: false,
		});
	}
	await respond(
		NAMES.commitEdit,
		{
			committed: true,
			headNodeId: nodeId,
			updatedAt,
			pointerRevision: revision,
		},
		{
			server: {
				currentNodeId: nodeId,
				markdown,
				updatedAt,
				pointerRevision: revision,
				markdownHeadNodeId: nodeId,
			},
			dag,
		},
	);
}

/**
 * Answer whatever is outstanding, in send order, by function name. For tests
 * whose point is the end state rather than the exact sequence of writes.
 */
/** Answer any autosaves the client sent ahead of the write under test. */
async function settleSavesAhead(updatedAt = 1_500): Promise<void> {
	while (mutationCalls.find((c) => !c.settled)?.name === NAMES.updateMarkdown) {
		await respond(NAMES.updateMarkdown, {
			updatedAt,
			stale: false,
			headMoved: false,
		});
	}
}

/**
 * Fail the oldest unanswered mutation the way the SERVER fails one.
 *
 * A rejected Convex mutation promise is never a lost connection: the client
 * retries offline and internal failures itself until the server confirms, so a
 * rejection means the server ran the function and refused — an application,
 * developer or limit error. Modelling a dropped connection as a rejection is
 * what made the old harness bless a retry loop that can never succeed; a
 * disconnection is modelled by simply LEAVING a call unanswered.
 */
async function failNext(expectedName: string, error: unknown): Promise<void> {
	const call = mutationCalls.find((c) => !c.settled);
	if (!call) throw new Error(`no unanswered mutation; wanted ${expectedName}`);
	if (call.name !== expectedName) {
		throw new Error(
			`next unanswered mutation is ${call.name}, not ${expectedName}`,
		);
	}
	call.settled = true;
	await act(async () => {
		call.reject(error);
	});
}

/**
 * The server RAN the function and refused it, the only way a call can be known
 * to be unretryable. Deterministic refusals carry a `code`; everything else the
 * client must treat as possibly transient.
 */
async function refuseNext(
	expectedName: string,
	message = "Server Error: refused",
	code = "invalid_argument",
): Promise<void> {
	await failNext(expectedName, new ConvexError({ code, message }));
}

/**
 * A rejection with no refusal code: an OCC conflict that outlived Convex's own
 * retries, a load-shedding disconnect, a rate limit. An identical later call
 * can succeed, so this must never be treated as terminal.
 */
async function stumbleNext(
	expectedName: string,
	message = "Documents read from or written to the ... table changed while this mutation was being run",
	data?: Record<string, unknown>,
): Promise<void> {
	await failNext(
		expectedName,
		data ? new ConvexError({ message, ...data }) : new Error(message),
	);
}

/** Calls made after `marker`, for measuring a second host on a shared client. */
function callsSince(marker: number, name: string): MutationCall[] {
	return mutationCalls.slice(marker).filter((c) => c.name === name);
}

/** Calls the client has sent and not yet had answered. */
function outstanding(): MutationCall[] {
	return mutationCalls.filter((c) => !c.settled);
}

/**
 * Only one history write may be on the wire at a time. Two in flight means the
 * pump was re-entered while the head was pending — which sends the head twice,
 * and `versions.create` is not idempotent.
 */
function expectOneWriteInFlight(): void {
	const live = outstanding().filter((c) => c.name !== NAMES.updateMarkdown);
	expect(live.map((c) => c.name)).toHaveLength(1);
}

async function respondAllRemaining(
	results: Record<string, unknown>,
): Promise<void> {
	let next = mutationCalls.find((c) => !c.settled);
	while (next) {
		const result = results[next.name];
		if (result === undefined) {
			throw new Error(`no result supplied for ${next.name}`);
		}
		await respond(next.name, result);
		next = mutationCalls.find((c) => !c.settled);
	}
}

/** A mutation result plus the query state it becomes visible alongside. */
type Answer = { result: unknown; snapshot?: Snapshot };

/** Did this response say the write landed? Those must carry a snapshot. */
function isSuccessfulWrite(result: unknown): boolean {
	const r = result as {
		committed?: boolean;
		applied?: boolean;
		stale?: boolean;
	};
	if (r.committed === true) return true;
	if (r.applied === true) return true;
	if (r.stale === false) return true;
	return false;
}

/**
 * Answer every outstanding mutation in the order the client sent them, one
 * answer per CALL rather than per function: two saves in a row leave the
 * document in different states, and reusing one answer for both describes a
 * backend that forgot the first.
 *
 * A successful write MUST supply a snapshot. On the real client a write that
 * landed is already reflected in the reactive queries by the time its result
 * arrives, so reporting success while leaving the queries on the old document
 * is a state the backend cannot produce — and the state stale-pointer bugs hide
 * in.
 */
async function drain(answers: Array<Answer & { name: string }>): Promise<void> {
	for (const answer of answers) {
		const next = mutationCalls.find((c) => !c.settled);
		if (!next) throw new Error(`no unanswered mutation for ${answer.name}`);
		if (isSuccessfulWrite(answer.result) && !answer.snapshot) {
			throw new Error(
				`${answer.name} reports success with no query snapshot; a landed write is always already visible to the queries`,
			);
		}
		await respond(answer.name, answer.result, answer.snapshot);
	}
	const leftover = mutationCalls.find((c) => !c.settled);
	if (leftover) throw new Error(`no answer supplied for ${leftover.name}`);
}

// SAFETY: Id<"documents"> is a branded string; the mocked Convex client never
// dereferences it.
const DOC_ID = "doc1" as Id<"documents">;
const ROOT = "00000000-0000-4000-8000-000000000000";
const TYPED = "The quick brown fox jumps over the lazy dog.";
const AI = "The quick brown fox jumped over the lazy dog.";
const REMOTE = "01REMOTEBRANCHNODE0000000";
const REMOTE_TEXT = "A sentence written on the other device.";

function rootNode(snapshot = ""): HistoryNode {
	return {
		nodeId: ROOT,
		parentNodeId: null,
		patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
		snapshot,
		selection: null,
		origin: "server",
		createdAt: 1,
	};
}

/** A node another device committed on the same root. */
function remoteNode(): HistoryNode {
	return {
		nodeId: REMOTE,
		parentNodeId: ROOT,
		patch: JSON.stringify({ from: 0, to: 0, insert: REMOTE_TEXT }),
		snapshot: REMOTE_TEXT,
		selection: null,
		origin: "other-device",
		createdAt: 2,
	};
}

/** A minimal EditorHandle whose text the harness reads and writes. */
function fakeHandle(): EditorHandle & {
	text: string;
	focused: boolean;
	caret: number;
	seeds: string[];
} {
	const handle = {
		text: "",
		focused: false,
		caret: 0,
		/** Every value ever seeded, so a test can assert what was never shown. */
		seeds: [] as string[],
		seed(markdown: string) {
			handle.seeds.push(markdown);
			handle.text = markdown;
		},
		getCanonicalMarkdown: () => handle.text,
		exportCaret: () => ({
			offset: handle.caret,
			anchor: handle.caret,
			head: handle.caret,
		}),
		importCaret(caret: { head: number }) {
			handle.caret = caret.head;
		},
		focus() {},
		isFocused: () => handle.focused,
		getRootElement: () => null,
		runFormat() {},
	};
	return handle;
}

function sourceHandle() {
	let latest = new TextSnapshot("");
	const handle = Object.assign(fakeHandle(), {
		serialized: 0,
		getTextSnapshot() {
			if (latest.typed !== handle.text) {
				latest = new TextSnapshot(handle.text, (typed) => {
					handle.serialized += 1;
					return normalizeMarkdown(typed);
				});
			}
			return latest;
		},
		getCanonicalMarkdown(): string {
			return handle.getTextSnapshot().toCanonical();
		},
	});
	return handle;
}

/** What the reactive `documents.get` query is currently reporting. */
type ServerDoc = {
	currentNodeId: string;
	markdown: string;
	updatedAt: number;
	pointerRevision: number;
	/** Undefined models a legacy headless save: markdown of unknown provenance. */
	markdownHeadNodeId?: string;
};

let titleError: Error | null = null;
const titleOf = (markdown: string) => {
	if (titleError) throw titleError;
	return readTextFacts(markdown).title;
};

/**
 * Mounts the sync hook and the history hook wired exactly as workspace-context
 * wires them, because the contract between the two — who projects remote state,
 * who may flush, who is allowed to clear the draft — is what these tests are
 * about. Exercising either hook alone proves nothing about it.
 */
function mountStudio(
	handle: ReturnType<typeof fakeHandle>,
	options?: { isHandleReady: () => boolean },
) {
	const container = document.createElement("div");
	document.body.appendChild(container);
	let root: Root;
	let history!: HistoryController;
	let sync!: ReturnType<typeof useDocumentSync>;
	let syncStatus: SyncStatus = "idle";
	/** What workspace-context would hand the panes to render. */
	let projectedMarkdown: string | null = null;
	/** Every value published, so a test can assert a transition was announced. */
	const projectionLog: string[] = [];
	let onEditorChange: () => void = () => {};
	const pointerLog: Array<string | null> = [];
	const getEditorHandle = () =>
		options?.isHandleReady() === false ? null : handle;

	function Harness(props: { server: ServerDoc | undefined }) {
		const { server } = props;
		const historyApiRef = useRef<DocumentHistory | null>(null);
		const getCurrentHeadNodeId = useCallback(
			() => historyApiRef.current?.getHeadNodeId() ?? null,
			[],
		);
		const getDraftLineage = useCallback(
			() => historyApiRef.current?.getDraftLineage() ?? null,
			[],
		);
		const getHasPendingDraft = useCallback(
			() => historyApiRef.current?.hasPendingDraft() ?? false,
			[],
		);
		const getIsCommitted = useCallback(
			(markdown: string) =>
				historyApiRef.current?.isCommitted(markdown) ?? false,
			[],
		);
		const reconcileRemote = useCallback(
			() => historyApiRef.current?.reconcileRemote() ?? false,
			[],
		);

		const syncHook = useDocumentSync({
			documentId: DOC_ID,
			getEditorHandle,
			serverMarkdown: server?.markdown,
			serverUpdatedAt: server?.updatedAt,
			enabled: server !== undefined,
			getCurrentHeadNodeId,
			getDraftLineage,
			getHasPendingDraft,
			getIsCommitted,
			reconcileRemote,
			deriveTitle: titleOf,
		});
		sync = syncHook;

		const h = useDocumentHistory({
			documentId: DOC_ID,
			getEditorHandle,
			serverCurrentNodeId: server?.currentNodeId,
			serverMarkdown: server?.markdown,
			serverUpdatedAt: server?.updatedAt,
			serverPointerRevision: server?.pointerRevision,
			serverMarkdownHeadNodeId: server?.markdownHeadNodeId,
			getBaselineUpdatedAt: syncHook.getBaselineUpdatedAt,
			recoveryReady: syncHook.recoveryReady,
			getRecoveredDraft: syncHook.getRecoveredDraft,
			getKeptDrafts: syncHook.getKeptDrafts,
			keepRecoveredDraft: syncHook.keepRecoveredDraft,
			onKeptDraftSettled: syncHook.settleKeptDraft,
			onDraftConflict: syncHook.reportDraftConflict,
			enabled: server !== undefined,
			origin: "test-device",
			deriveTitle: titleOf,
			onProjection: (projection) => {
				// Mirrors workspace-context: publish for the panes, then decide
				// whether it counts as saved.
				projectedMarkdown = projection.markdown;
				projectionLog.push(projection.markdown);
				if (projection.serverMarkdown !== undefined) {
					syncHook.acceptRemoteProjection(
						projection.serverMarkdown,
						projection.serverUpdatedAt,
					);
				}
				if (projection.source === "server") {
					syncHook.acceptRemoteProjection(
						projection.markdown,
						projection.serverUpdatedAt,
						projection.resolvedProjectionId,
					);
				} else if (projection.source === "recovered-draft") {
					syncHook.adoptRecoveredDraft(
						projection.markdown,
						projection.projectionId ?? crypto.randomUUID(),
					);
				} else {
					syncHook.markLocalProjectionPending(
						projection.markdown,
						projection.projectionId ?? crypto.randomUUID(),
						projection.kind ?? "draft",
						projection.pointerNodeId,
					);
				}
			},
			onProjectionSettled: syncHook.settleLocalProjection,
			getPendingProjectionId: syncHook.getPendingProjectionId,
			getIsBackedUp: syncHook.getIsBackedUp,
		});
		historyApiRef.current = h;
		history = h;
		syncStatus = syncHook.syncStatus;

		const flushSync = syncHook.flushSync;
		const headKnown = h.currentNodeId !== null;
		useEffect(() => {
			if (!headKnown) return;
			void flushSync();
		}, [headKnown, flushSync]);

		// The studio's single change handler: autosave and undo tree see every
		// edit through the same call, in the same order the app makes it.
		onEditorChange = () => {
			syncHook.handleEditorChange();
			h.recordChange();
		};

		if (pointerLog[pointerLog.length - 1] !== h.currentNodeId) {
			pointerLog.push(h.currentNodeId);
		}
		return null;
	}

	function render(server: ServerDoc | undefined) {
		act(() => {
			root.render(createElement(Harness, { server }));
		});
	}
	// Let respond() advance the query snapshot before it settles a mutation.
	renderServer = (server: ServerDoc) => {
		root.render(createElement(Harness, { server }));
	};

	act(() => {
		root = createRoot(container);
	});

	return {
		render,
		pointerLog,
		get history() {
			return history;
		},
		get sync() {
			return sync;
		},
		get syncStatus() {
			return syncStatus;
		},
		get projectedMarkdown() {
			return projectedMarkdown;
		},
		projectionLog,
		/** Type, exactly as the studio reports it: one handler, both hooks. */
		type(text: string) {
			act(() => {
				handle.text = text;
				onEditorChange();
			});
		},
		/** Run whatever the app would do synchronously, inside one React batch. */
		run(fn: () => void) {
			act(fn);
		},
		unmount() {
			act(() => root.unmount());
			container.remove();
		},
	};
}

/** Let debounces, the 2s idle timer and settled promises land. */
async function settle(ms = 3_000) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

describe("decideServerPointer", () => {
	const base = { serverCurrentNodeId: "remote", serverPointerRevision: 7 };

	it("adopts any pointer when this client has no move outstanding", () => {
		expect(decideServerPointer({ ...base, localMove: null })).toBe("adopt");
	});

	it("ignores the pre-move pointer while our write is in flight", () => {
		expect(
			decideServerPointer({
				...base,
				localMove: {
					token: 1,
					nodeId: "local",
					appliedRevision: null,
					markdown: "x",
					projectionId: "p1",
				},
			}),
		).toBe("ignore");
	});

	it("ignores an observation older than our own write", () => {
		expect(
			decideServerPointer({
				...base,
				serverPointerRevision: 6,
				localMove: {
					token: 1,
					nodeId: "local",
					appliedRevision: 7,
					markdown: "x",
					projectionId: "p1",
				},
			}),
		).toBe("ignore");
	});

	it("adopts an observation newer than our own write", () => {
		expect(
			decideServerPointer({
				...base,
				serverPointerRevision: 8,
				localMove: {
					token: 1,
					nodeId: "local",
					appliedRevision: 7,
					markdown: "x",
					projectionId: "p1",
				},
			}),
		).toBe("adopt");
	});

	it("adopts on an equal revision naming a different node", () => {
		// One revision is one pointer write, so this should not arise. If it ever
		// does, adopting is the safe direction — the failure being fixed is
		// ignoring real remote moves, never adopting too eagerly.
		expect(
			decideServerPointer({
				...base,
				serverPointerRevision: 7,
				localMove: {
					token: 1,
					nodeId: "local",
					appliedRevision: 7,
					markdown: "x",
					projectionId: "p1",
				},
			}),
		).toBe("adopt");
	});

	it("settles once the server echoes our own move back", () => {
		expect(
			decideServerPointer({
				...base,
				serverCurrentNodeId: "local",
				localMove: {
					token: 1,
					nodeId: "local",
					appliedRevision: null,
					markdown: "x",
					projectionId: "p1",
				},
			}),
		).toBe("settled");
	});
});

/** A node another device committed and then kept typing past. */
const LOCAL_NODE = "01LOCALCOMMITNODE00000000";
const LOCAL_TEXT = "Text device A committed as a node.";
const AHEAD_TEXT = "Text device A committed as a node, plus unsaved words.";

function localNode(): HistoryNode {
	return {
		nodeId: LOCAL_NODE,
		parentNodeId: ROOT,
		patch: JSON.stringify({ from: 0, to: 0, insert: LOCAL_TEXT }),
		snapshot: LOCAL_TEXT,
		selection: null,
		origin: "other-device",
		createdAt: 2,
	};
}

const AT_ROOT: ServerDoc = {
	currentNodeId: ROOT,
	markdown: "",
	updatedAt: 1_000,
	pointerRevision: 1,
	markdownHeadNodeId: ROOT,
};

describe("studio sync + history contract", () => {
	beforeEach(() => {
		// SAFETY: React reads this flag off the global object in dev builds; the
		// cast only names the property it looks for.
		(
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT = true;
		mutationCalls.length = 0;
		dagRows = undefined;
		renderServer = null;
		installLocalStorage();
		vi.useFakeTimers();
	});

	it("plan 022: undo after an AI accept returns to the typed sentence", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		expect(s.history.currentNodeId).toBe(ROOT);

		s.type(TYPED);
		await settle(600);
		const typedNodeId = s.history.currentNodeId;
		if (!typedNodeId) throw new Error("the typed sentence committed no node");
		expect(typedNodeId).not.toBe(ROOT);

		const afterCommit: ServerDoc = {
			currentNodeId: typedNodeId,
			markdown: TYPED,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: typedNodeId,
		};
		const dagAfterCommit = [
			rootNode(),
			...s.history.nodes.filter((n) => n.nodeId !== ROOT),
		];
		await drain([
			{
				name: NAMES.commitEdit,
				result: {
					committed: true,
					headNodeId: typedNodeId,
					updatedAt: 2_000,
					pointerRevision: 2,
				},
				snapshot: { server: afterCommit, dag: dagAfterCommit },
			},
		]);
		s.render(afterCommit);

		// The AI transform's own commit path: seed, record, flush, one node.
		s.run(() => {
			s.history.commitProgrammatic(AI, { origin: "ai:grammar" });
		});
		const aiNodeId = s.history.currentNodeId;
		expect(aiNodeId).not.toBe(typedNodeId);
		expect(handle.text).toBe(AI);

		// THE RACE: a markdown save bumps updatedAt while
		// currentNodeId still names the pre-AI node — a stale pointer wearing a
		// fresh timestamp. The unchanged pointer revision is what exposes it.
		s.render({
			currentNodeId: typedNodeId,
			markdown: AI,
			updatedAt: 3_000,
			pointerRevision: 2,
		});
		expect(s.history.currentNodeId).toBe(aiNodeId);

		s.run(() => s.history.undo());
		expect(s.history.currentNodeId).toBe(typedNodeId);
		expect(handle.text).toBe(TYPED);
		s.unmount();
	});

	it("R1: does not autosave before the head is known, then flushes once it is", async () => {
		const handle = fakeHandle();
		dagRows = undefined; // the DAG query has not resolved
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type("typed before history hydrated");
		await settle();

		// A headless write has no compare-and-set and would land under whichever
		// branch currently owns the document.
		expect(callsTo(NAMES.updateMarkdown)).toEqual([]);
		expect(s.syncStatus).toBe("unsynced");

		dagRows = [rootNode()];
		s.render(AT_ROOT);
		await settle();

		// It names the head that existed when the flush ran — the root, since the
		// held keystrokes are still an open draft at that point.
		const saves = callsTo(NAMES.updateMarkdown);
		expect(saves.length).toBeGreaterThan(0);
		expect(saves[0]?.args.expectedHeadNodeId).toBe(ROOT);
		s.unmount();
	});

	it("R1: does not replace a saved document with empty text while its editor mounts", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle, { isHandleReady: () => false });

		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LOCAL_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(0);

		// History can hydrate before Milkdown registers its handle. The automatic
		// post-hydration flush must wait for a real source, not invent an empty draft
		// from the temporarily missing handle.
		expect(s.projectedMarkdown).toBe(LOCAL_TEXT);
		expect(callsTo(NAMES.updateMarkdown)).toEqual([]);
		s.unmount();
	});

	it("R2: keeps the draft dirty when the server reports the head moved", async () => {
		const handle = fakeHandle();
		const DRAFT = "a draft this device will lose the head for";
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(DRAFT);
		await settle(600);

		// Only clears caused by the divergence count; an earlier no-op flush
		// legitimately clears an empty draft on open.
		const clearsBefore = removedKeys.length;
		await drain([
			{
				name: NAMES.commitEdit,
				result: {
					committed: false,
					diverged: true,
					remoteHeadNodeId: REMOTE,
					remotePointerRevision: 5,
				},
			},
		]);

		// The draft must never be DISCARDED here: only a completed projection may
		// retire it, and nothing has replaced this text yet. Asserting on the
		// stored value alone is not enough — a following flush attempt rewrites
		// it, which would hide a deletion.
		expect(removedKeys.slice(clearsBefore)).toEqual([]);
		expect(loadDraft(DOC_ID)?.markdown).toBe(DRAFT);
		expect(s.syncStatus).not.toBe("saved");

		// The in-memory half of the same rule: the unload guard must still fire,
		// or the writer closes the tab on unsaved text with no warning.
		const unload = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(unload);
		expect(unload.defaultPrevented).toBe(true);
		s.unmount();
	});

	it("R3: adoption projects the editor text, not just the pointer", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		dagRows = [rootNode(), remoteNode()];
		s.render({
			currentNodeId: REMOTE,
			markdown: REMOTE_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
		});
		await settle();

		expect(s.history.currentNodeId).toBe(REMOTE);
		// The pointer used to move while the editor kept showing the old text.
		expect(handle.text).toBe(REMOTE_TEXT);
		s.unmount();
	});

	it("R4: adopts on idle even though the editor never loses focus", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// vim and full-screen never release DOM focus.
		handle.focused = true;
		s.type(TYPED);
		await settle(600);
		const typedHead = s.history.currentNodeId ?? ROOT;
		const afterTyping: ServerDoc = {
			currentNodeId: typedHead,
			markdown: TYPED,
			updatedAt: 1_500,
			pointerRevision: 2,
			markdownHeadNodeId: typedHead,
		};
		const dagAfterTyping = [
			rootNode(),
			...s.history.nodes.filter((n) => n.nodeId !== ROOT),
		];
		await drain([
			{
				name: NAMES.commitEdit,
				result: {
					committed: true,
					headNodeId: typedHead,
					updatedAt: 1_500,
					pointerRevision: 2,
				},
				snapshot: { server: afterTyping, dag: dagAfterTyping },
			},
		]);

		dagRows = [rootNode(), remoteNode()];
		s.render({
			currentNodeId: REMOTE,
			markdown: REMOTE_TEXT,
			updatedAt: 2_000,
			pointerRevision: 3,
		});
		expect(s.history.currentNodeId).not.toBe(REMOTE);

		await settle();
		expect(handle.focused).toBe(true);
		expect(s.history.currentNodeId).toBe(REMOTE);
		expect(handle.text).toBe(REMOTE_TEXT);
		s.unmount();
	});

	it("R4: still refuses to project over keystrokes no node has captured", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// Typed, never committed: this text exists nowhere else.
		s.run(() => {
			handle.text = "half a sentence";
			s.history.recordChange();
		});

		dagRows = [rootNode(), remoteNode()];
		s.render({
			currentNodeId: REMOTE,
			markdown: REMOTE_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
		});
		await act(async () => {
			window.dispatchEvent(new Event("focusout"));
		});

		expect(s.history.currentNodeId).toBe(ROOT);
		expect(handle.text).toBe("half a sentence");
		s.unmount();
	});

	it("X1: stands down from autosave while a remote head is queued", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);

		// Answer everything outstanding, or the flush pipeline stays busy and the
		// assertion below would hold for the wrong reason. The commit is refused:
		// another device owns the head, and its node is NOT in this client's DAG
		// yet, so the projection cannot run.
		await drain([
			{
				name: NAMES.commitEdit,
				result: {
					committed: false,
					diverged: true,
					remoteHeadNodeId: REMOTE,
					remotePointerRevision: 5,
				},
			},
		]);
		await settle(0);

		const savesBefore = callsTo(NAMES.updateMarkdown).length;
		const clearsBefore = removedKeys.length;
		s.type("still typing after the divergence");
		await settle();

		// Adopting the winner's head here would let the CAS pass and write THIS
		// device's text under their branch — the precise thing the CAS prevents.
		expect(callsTo(NAMES.updateMarkdown).length).toBe(savesBefore);
		expect(s.syncStatus).toBe("unsynced");
		expect(removedKeys.slice(clearsBefore)).toEqual([]);
		s.unmount();
	});

	it("X2: projects a draft the other device saved ahead of its last node", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// Device A committed LOCAL_NODE, then its autosave stored AHEAD_TEXT
		// against that same head without closing a new node.
		dagRows = [rootNode(), localNode()];
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		// Nothing was ever typed here, so the editor is already idle and the
		// projection lands on this render — before any grouping boundary closes.
		await settle(0);

		expect(s.history.currentNodeId).toBe(LOCAL_NODE);
		// Projecting materialize(LOCAL_NODE) would silently drop the words that
		// exist only in documents.markdown.
		expect(handle.text).toBe(AHEAD_TEXT);

		// And this device must not then save the node's text back over them.
		const overwrote = callsTo(NAMES.updateMarkdown).some(
			(c) => c.args.markdown === LOCAL_TEXT,
		);
		expect(overwrote).toBe(false);

		// The other device is still typing that text. Turning it into a node here
		// would move the head under it, and its own commits would be refused.
		await settle(10_000);
		expect(callsTo(NAMES.commitEdit)).toEqual([]);

		// A later autosave from it is followed the same way.
		const FURTHER_TEXT = `${AHEAD_TEXT} And more.`;
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: FURTHER_TEXT,
			updatedAt: 3_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(10_000);
		expect(handle.text).toBe(FURTHER_TEXT);
		expect(callsTo(NAMES.commitEdit)).toEqual([]);

		// The controller sits on the node, so the first edit made here turns the
		// draft into an ordinary child of that node before its own.
		s.type(`${FURTHER_TEXT} Mine.`);
		await settle(600);
		const [rescued] = callsTo(NAMES.commitEdit);
		expect(rescued?.args.markdown).toBe(FURTHER_TEXT);
		expect(rescued?.args.expectedHeadNodeId).toBe(LOCAL_NODE);
		s.unmount();
	});

	it("X2: opening a document another device is typing in commits nothing", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(10_000);

		expect(handle.text).toBe(AHEAD_TEXT);
		expect(callsTo(NAMES.commitEdit)).toEqual([]);
		s.unmount();
	});

	it.each([
		2, 4,
	])("X2: follows the other device back to the node's own text (revision %i)", async (pointerRevision) => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		const ahead = {
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		};
		s.render(ahead);
		await settle(1_000);
		expect(handle.text).toBe(AHEAD_TEXT);
		expect(s.history.getHeldText()).toBe(AHEAD_TEXT);

		s.render({
			...ahead,
			markdown: LOCAL_TEXT,
			updatedAt: 3_000,
			pointerRevision,
		});
		await settle(3_000);

		expect(handle.text).toBe(LOCAL_TEXT);
		expect(s.projectedMarkdown).toBe(LOCAL_TEXT);
		s.run(() => s.history.flush());
		expect(callsTo(NAMES.commitEdit)).toEqual([]);
		s.unmount();
	});

	it("X2: another device's text becomes a node before the head moves past an earlier host", async () => {
		const EARLIER = "01EARLIERHOSTCOMMIT000000";
		saveDraft(DOC_ID, LOCAL_TEXT, "earlier-move", {
			kind: "pointer",
			pointerNodeId: LOCAL_NODE,
			baseNodeIds: [LOCAL_NODE],
			serverHeadNodeIds: [LOCAL_NODE, EARLIER],
		});
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(1_000);
		expect(s.history.getHeldText()).toBe(AHEAD_TEXT);

		dagRows = [
			rootNode(),
			localNode(),
			{ ...localNode(), nodeId: EARLIER, parentNodeId: LOCAL_NODE },
		];
		s.render({
			currentNodeId: EARLIER,
			markdown: LOCAL_TEXT,
			updatedAt: 3_000,
			pointerRevision: 3,
			markdownHeadNodeId: EARLIER,
		});
		await settle(500);
		expect(callsTo(NAMES.updatePointer)).toEqual([]);
		const [saved] = callsTo(NAMES.commitEdit);
		expect(saved?.args.markdown).toBe(AHEAD_TEXT);

		await respond(NAMES.commitEdit, {
			committed: false,
			diverged: true,
			remoteHeadNodeId: EARLIER,
			remotePointerRevision: 3,
		});
		expect(lastCallTo(NAMES.updatePointer)?.args.markdown).toBe(AHEAD_TEXT);
		expect(handle.text).toBe(AHEAD_TEXT);
		s.unmount();
	});

	it("X2: a flush of typed text only leaves the other device's text held", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(1_000);

		s.run(() => s.history.flush({ typedOnly: true }));
		expect(callsTo(NAMES.commitEdit)).toEqual([]);

		s.type(`${AHEAD_TEXT} Mine.`);
		s.run(() => s.history.flush({ typedOnly: true }));
		expect(s.history.getHeldText()).toBeNull();
		expect(s.history.getRecordedText()).toBe(`${AHEAD_TEXT} Mine.`);
		s.unmount();
	});

	it("Y1: never promotes markdown of unknown provenance into the tree", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// A legacy client saved without the compare-and-set, so the server holds
		// text with no stamp. It may belong to a branch this device knows nothing
		// about; the node's own materialization is the only trustworthy value.
		dagRows = [rootNode(), localNode()];
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: "text from a legacy client with no provenance",
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: undefined,
		});
		await settle();

		expect(s.history.currentNodeId).toBe(LOCAL_NODE);
		expect(handle.text).toBe(LOCAL_TEXT);
		// Nothing untrusted was turned into a node.
		const promoted = callsTo(NAMES.commitEdit).some(
			(c) => c.args.markdown === "text from a legacy client with no provenance",
		);
		expect(promoted).toBe(false);
		s.unmount();
	});

	it("Y1: distrusts a stamp naming a different head", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		dagRows = [rootNode(), localNode()];
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			// The stored text belongs to some other branch's head.
			markdownHeadNodeId: REMOTE,
		});
		await settle();

		expect(handle.text).toBe(LOCAL_TEXT);
		s.unmount();
	});

	it("Y2: projects a newer same-head draft instead of treating it as a no-op", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		// This device is already sitting on LOCAL_NODE.
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LOCAL_TEXT,
			updatedAt: 1_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle();
		expect(s.history.currentNodeId).toBe(LOCAL_NODE);
		expect(handle.text).toBe(LOCAL_TEXT);

		// The other device keeps typing: markdown and updatedAt move, the pointer
		// does not. The pointer being unchanged used to make this a no-op.
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 4_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle();

		expect(handle.text).toBe(AHEAD_TEXT);
		const overwrote = callsTo(NAMES.updateMarkdown).some(
			(c) => c.args.markdown === LOCAL_TEXT,
		);
		expect(overwrote).toBe(false);
		s.unmount();
	});

	it("Y3: an undo straight after a projection keeps the rescued draft", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LOCAL_TEXT,
			updatedAt: 1_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle();

		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 4_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		// Nothing was typed, so the projection lands immediately; stop well before
		// the 500ms grouping boundary, which is the state Y3 is about.
		await settle(0);
		expect(handle.text).toBe(AHEAD_TEXT);

		// Undo before typing anything. The rescued draft must become a node first,
		// or this navigation would discard it.
		s.run(() => s.history.undo());

		const rescued = callsTo(NAMES.commitEdit).find(
			(c) => c.args.markdown === AHEAD_TEXT,
		);
		expect(rescued?.args.expectedHeadNodeId).toBe(LOCAL_NODE);
		expect(handle.text).toBe(LOCAL_TEXT);
		s.unmount();
	});

	it("Y3: a version tag straight after a projection names the flushed node", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LOCAL_TEXT,
			updatedAt: 1_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle();

		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 4_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		// Tag while the rescued draft is still OPEN — before the grouping boundary
		// would have closed it for us.
		await settle(0);

		await act(async () => {
			void s.history.tagVersion("after projection");
		});

		// The tag is queued behind the commit that created the node it names — a
		// tag can otherwise reach the server before that node exists.
		await settleSavesAhead();
		const flushedNode = s.history.currentNodeId ?? LOCAL_NODE;
		await ackHeadCommit(flushedNode, AHEAD_TEXT, 5_000, 3, [
			rootNode(),
			localNode(),
			...s.history.nodes.filter(
				(n) => n.nodeId !== ROOT && n.nodeId !== LOCAL_NODE,
			),
		]);

		// Reading the pointer before the flush would tag the pre-draft node.
		const tagged = lastCallTo(getFunctionName(api.versions.create));
		expect(tagged?.args.nodeId).toBe(s.history.currentNodeId);
		expect(tagged?.args.nodeId).not.toBe(LOCAL_NODE);
		s.unmount();
	});

	it("V2: a preview-only pane receives the projection through the published markdown", async () => {
		const preview = fakeHandle();
		preview.readOnly = true; // a preview pane registers no writable handle
		const s = mountStudio(preview);
		dagRows = [rootNode()];
		s.render(AT_ROOT);

		dagRows = [rootNode(), remoteNode()];
		s.render({
			currentNodeId: REMOTE,
			markdown: REMOTE_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: REMOTE,
		});
		await settle();

		// Y4 used to DEFER here, because seeding a preview handle is a no-op and
		// advancing the pointer would have claimed a projection no surface
		// received. The pane now renders the published projection, so it does
		// reach the writer — deferring would strand a preview pane on stale text
		// for as long as it stayed in preview.
		expect(s.projectedMarkdown).toBe(REMOTE_TEXT);
		expect(s.history.currentNodeId).toBe(REMOTE);
		// Nothing was seeded into the read-only surface.
		expect(preview.seeds).not.toContain(REMOTE_TEXT);

		// And switching to a writable lens must not flush stale text back.
		const staleFlush = callsTo(NAMES.updateMarkdown).some(
			(c) => c.args.markdown === "",
		);
		expect(staleFlush).toBe(false);
		s.unmount();
	});

	it("Z1: first open never shows an unstamped legacy body, and never commits it", async () => {
		const handle = fakeHandle();
		const LEGACY = "body a pre-deploy tab saved under an unknown head";
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);

		// documents.markdown holds text with no provenance while the head's own
		// materialization is LOCAL_TEXT.
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LEGACY,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: undefined,
		});
		await settle(0);

		// The DAG is the only thing we know to be true — and the legacy body must
		// never reach the editor at all, not even for a frame before a correction.
		expect(handle.text).toBe(LOCAL_TEXT);
		expect(handle.seeds).not.toContain(LEGACY);
		// V2: this is what the panes render, so preview cannot show it either.
		expect(s.projectedMarkdown).toBe(LOCAL_TEXT);

		// And nothing may turn the legacy body into a node under this head.
		s.type(`${LOCAL_TEXT} typed after opening`);
		await settle(600);
		const commits = callsTo(NAMES.commitEdit);
		expect(commits.some((c) => String(c.args.markdown).includes(LEGACY))).toBe(
			false,
		);
		expect(lastCallTo(NAMES.commitEdit)?.args.expectedHeadNodeId).toBe(
			LOCAL_NODE,
		);
		s.unmount();
	});

	it("Z1: first open shows a stamped same-head draft and an undo keeps it", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);

		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(0);

		expect(handle.text).toBe(AHEAD_TEXT);

		// Undo immediately, before typing anything. The draft must reach the DAG
		// first or this navigation would discard the other device's work.
		s.run(() => s.history.undo());

		const rescued = callsTo(NAMES.commitEdit).find(
			(c) => c.args.markdown === AHEAD_TEXT,
		);
		expect(rescued?.args.expectedHeadNodeId).toBe(LOCAL_NODE);
		expect(handle.text).toBe(LOCAL_TEXT);
		s.unmount();
	});

	it("Z1: first open keeps an AI replacement as a child of the stamped draft", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);

		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(0);

		// Accepting an AI transform straight after opening: the draft it replaced
		// has to survive as its own node, or undo lands on the wrong text.
		s.run(() => {
			s.history.commitProgrammatic(AI, { origin: "ai:grammar" });
		});

		// The rescued draft's own node has to land before its descendant is sent.
		const rescuedHead =
			s.history.nodes.find((n) => n.nodeId !== ROOT && n.nodeId !== LOCAL_NODE)
				?.nodeId ?? LOCAL_NODE;
		await ackHeadCommit(rescuedHead, AHEAD_TEXT, 3_000, 3, [
			rootNode(),
			localNode(),
			...s.history.nodes.filter(
				(n) => n.nodeId !== ROOT && n.nodeId !== LOCAL_NODE,
			),
		]);

		const drafts = callsTo(NAMES.commitEdit).map((c) => c.args);
		const rescued = drafts.find((a) => a.markdown === AHEAD_TEXT);
		expect(rescued?.expectedHeadNodeId).toBe(LOCAL_NODE);
		const aiCommit = drafts.find((a) => a.markdown === AI);
		expect(aiCommit?.expectedHeadNodeId).toBe(
			(rescued?.node as { nodeId: string }).nodeId,
		);
		s.unmount();
	});

	it("Z2: a deferred projection is still newer than what the editor shows", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LOCAL_TEXT,
			updatedAt: 1_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(0);

		// This device is mid-sentence: an OPEN draft, which defers any projection.
		s.type(`${LOCAL_TEXT} Mine.`);

		// Device B saves a stamped draft at the same head. Deferring it advances
		// the compare-and-set token so a later save can still land — and that
		// token used to double as "what the editor shows", so the retry below
		// decided 3000 was not newer than 3000 and projected the node text over
		// B's draft.
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: AHEAD_TEXT,
			updatedAt: 3_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(0);
		expect(handle.text).toBe(`${LOCAL_TEXT} Mine.`);

		// The draft closes into a node and goes out.
		await settle(600);

		// A's own commit loses the head, so its draft stops blocking and the
		// projection finally runs.
		await drain([
			{
				name: NAMES.commitEdit,
				result: {
					committed: false,
					diverged: true,
					remoteHeadNodeId: LOCAL_NODE,
					remotePointerRevision: 2,
				},
			},
		]);
		await settle();

		expect(handle.text).toBe(`${AHEAD_TEXT} Mine.\n`);
		s.unmount();
	});

	it("V1: recovers a draft on a preview-only reload, and does not delete it", async () => {
		const preview = fakeHandle();
		preview.readOnly = true; // the only pane is preview: no editor handle
		const DRAFT = "unsaved words from the session that crashed";
		window.localStorage.setItem(
			`recto:draft:${DOC_ID}`,
			JSON.stringify({ markdown: DRAFT, updatedAt: 9_999, origin: "other" }),
		);

		dagRows = [rootNode(), localNode()];
		const s = mountStudio(preview);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LOCAL_TEXT,
			updatedAt: 1_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(0);

		// Recovery used to be gated on an editor handle, so with no pane to seed
		// it never ran; history then read "no local input", took the server text
		// and cleared the draft from storage.
		expect(s.projectedMarkdown).toBe(DRAFT);
		expect(loadDraft(DOC_ID)?.markdown).toBe(DRAFT);
		s.unmount();
	});

	it("V1: treats an intentionally empty recovered draft as a draft", async () => {
		const handle = fakeHandle();
		window.localStorage.setItem(
			`recto:draft:${DOC_ID}`,
			JSON.stringify({
				markdown: "",
				updatedAt: 9_999,
				baseNodeIds: [LOCAL_NODE],
			}),
		);

		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LOCAL_TEXT,
			updatedAt: 1_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(0);

		// Deleting everything is a draft the writer meant to keep; reading it as
		// "no draft" silently restored the text they had removed.
		expect(handle.text).toBe("");
		expect(s.projectedMarkdown).toBe("");
		s.unmount();
	});

	it("V3: a recovered draft is unsaved, and is written rather than dropped", async () => {
		const handle = fakeHandle();
		const DRAFT = "recovered but never sent";
		window.localStorage.setItem(
			`recto:draft:${DOC_ID}`,
			JSON.stringify({ markdown: DRAFT, updatedAt: 9_999, origin: "other" }),
		);

		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LOCAL_TEXT,
			updatedAt: 1_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		await settle(0);

		// Marked as flushed, it would be cleared from storage and never written:
		// the draft would simply vanish. It must be dirty — in flight or waiting,
		// but never already "saved".
		expect(s.syncStatus).not.toBe("saved");
		await settle();
		const sent = callsTo(NAMES.updateMarkdown).some(
			(c) => c.args.markdown === DRAFT,
		);
		const committed = callsTo(NAMES.commitEdit).some(
			(c) => c.args.markdown === DRAFT,
		);
		expect(sent || committed).toBe(true);
		s.unmount();
	});

	it("V4: an AI commit tags the AI node, not the draft it replaced", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// An open draft the writer typed, then an AI transform accepted on top.
		s.type(TYPED);
		s.run(() => {
			s.history.commitProgrammatic(AI, { origin: "ai:grammar" });
		});

		// Sequential outbox: the typed node lands, then the AI node goes out.
		const typedHead = s.history.nodes[1]?.nodeId ?? ROOT;
		await ackHeadCommit(typedHead, TYPED, 2_000, 2, [
			rootNode(),
			...s.history.nodes.filter((n) => n.nodeId !== ROOT),
		]);

		const typedNode = callsTo(NAMES.commitEdit).find(
			(c) => c.args.markdown === TYPED,
		);
		const aiNode = callsTo(NAMES.commitEdit).find(
			(c) => c.args.markdown === AI,
		);
		expect(typedNode).toBeDefined();
		expect(aiNode).toBeDefined();
		// Claiming the origin before flushing gave the writer's own text the AI
		// tag and left the AI's node looking like an ordinary device edit.
		expect((typedNode?.args.node as { origin: string }).origin).toBe(
			"test-device",
		);
		expect((aiNode?.args.node as { origin: string }).origin).toBe("ai:grammar");
		s.unmount();
	});

	it("V4: an AI result identical to the current text commits nothing", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// An OPEN draft, then an AI result identical to it. Reading the head
		// before the flush made the flush's own node look like the AI's work.
		s.type(TYPED);
		const before = callsTo(NAMES.commitEdit).length;

		let returned: string | null = "not-null";
		s.run(() => {
			returned = s.history.commitProgrammatic(TYPED, { origin: "ai:grammar" });
		});

		// Reading the head before the flush made an unchanged AI result look like
		// it had committed a node.
		expect(returned).toBeNull();
		// The draft's own node is expected; the AI must not add a second one.
		expect(callsTo(NAMES.commitEdit).length).toBe(before + 1);
		expect(lastCallTo(NAMES.commitEdit)?.args.markdown).toBe(TYPED);
		s.unmount();
	});

	it("U1: publishes every local transition, so a preview pane keeps up", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// A grouped edit.
		s.type(TYPED);
		await settle(600);
		expect(s.projectedMarkdown).toBe(TYPED);

		// An AI commit.
		s.run(() => {
			s.history.commitProgrammatic(AI, { origin: "ai:grammar" });
		});
		expect(s.projectedMarkdown).toBe(AI);

		// Undo, then redo.
		s.run(() => s.history.undo());
		expect(s.projectedMarkdown).toBe(TYPED);
		s.run(() => s.history.redo());
		expect(s.projectedMarkdown).toBe(AI);

		// Every one of those was announced. Before this, they moved the editor
		// handle and the pointer while the published value — what a preview pane
		// of the same document renders — stayed on the previous node.
		expect(s.projectionLog).toEqual(["", TYPED, AI, TYPED, AI]);
		s.unmount();
	});

	it("U1: publishes a branch switch", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.run(() => s.history.navigateTo(REMOTE));

		expect(s.projectedMarkdown).toBe(REMOTE_TEXT);
		expect(handle.text).toBe(REMOTE_TEXT);
		s.unmount();
	});

	it("U4: writes an intentionally empty recovered draft", async () => {
		const handle = fakeHandle();
		window.localStorage.setItem(
			`recto:draft:${DOC_ID}`,
			JSON.stringify({
				markdown: "",
				updatedAt: 9_999,
				baseNodeIds: [LOCAL_NODE],
			}),
		);

		dagRows = [rootNode(), localNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: LOCAL_NODE,
			markdown: LOCAL_TEXT,
			updatedAt: 1_000,
			pointerRevision: 2,
			markdownHeadNodeId: LOCAL_NODE,
		});
		const clearsBefore = removedKeys.length;
		await settle();

		// Nothing is answered, so nothing has been written yet. "" used to equal
		// the initial lastFlushed value, so the no-op fast path declared the draft
		// already saved and DELETED the recovery copy — with no write behind it,
		// the writer's deletion was silently undone on the next open.

		expect(removedKeys.slice(clearsBefore)).toEqual([]);
		expect(s.syncStatus).not.toBe("saved");
		s.unmount();
	});

	it("T1: an AI accept whose commit is rejected stays recoverable", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);

		// Accepting an AI transform seeds programmatically — it never reaches the
		// editor's change handler, so nothing else marks it dirty.
		s.run(() => {
			s.history.commitProgrammatic(AI, { origin: "ai:grammar" });
		});
		expect(handle.text).toBe(AI);

		// Its commit is refused. The text must survive a reload: with sync still
		// reading "saved" and no recovery copy, it would simply be gone.
		await respondAllRemaining({
			[NAMES.commitEdit]: {
				committed: false,
				diverged: true,
				remoteHeadNodeId: REMOTE,
				remotePointerRevision: 9,
			},
			[NAMES.updateMarkdown]: {
				updatedAt: 2_000,
				stale: true,
				headMoved: true,
			},
		});

		expect(s.syncStatus).not.toBe("saved");
		expect(loadDraft(DOC_ID)?.markdown).toBe(AI);
		s.unmount();
	});

	it("T1: an unanswered pointer write is left to Convex, never re-sent", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.run(() => s.history.navigateTo(REMOTE));
		expect(s.projectedMarkdown).toBe(REMOTE_TEXT);

		// A pointer move changes no text, so nothing used to mark it dirty: the
		// pane showed a node the server had never heard of while reporting the
		// document "saved".
		expect(s.syncStatus).toBe("unsynced");

		// Going offline is a PENDING mutation, not a rejected one: the Convex
		// client holds it and retries until the server confirms. Re-sending it
		// ourselves would be a duplicate write, so nothing here may.
		await settle(30_000);
		expect(callsTo(NAMES.updatePointer)).toHaveLength(1);
		expect(s.history.hasPendingWrites).toBe(true);
		expect(s.history.blockedWrite).toBeNull();
		expect(s.syncStatus).not.toBe("saved");

		// Reconnected: the same call finally answers, and the move is done.
		await respond(
			NAMES.updatePointer,
			{
				applied: true,
				currentNodeId: REMOTE,
				updatedAt: 4_000,
				pointerRevision: 2,
			},
			{
				server: {
					currentNodeId: REMOTE,
					markdown: REMOTE_TEXT,
					updatedAt: 4_000,
					pointerRevision: 2,
					markdownHeadNodeId: REMOTE,
				},
			},
		);
		await settle();
		expect(callsTo(NAMES.updatePointer)).toHaveLength(1);
		expect(s.history.hasPendingWrites).toBe(false);
		expect(s.syncStatus).toBe("saved");
		s.unmount();
	});

	it("T3: bounds ensureRoot retries, then lets the writer try again", async () => {
		const handle = fakeHandle();
		dagRows = []; // a legacy document with no root node
		const s = mountStudio(handle);

		const toasts: string[] = [];
		const onToast = (event: Event) => {
			toasts.push((event as CustomEvent<{ message: string }>).detail.message);
		};
		window.addEventListener("recto:toast", onToast);

		s.render(AT_ROOT);

		// Fail every attempt, allowing plenty of time for any backoff to elapse.
		for (let round = 0; round < 8; round += 1) {
			const outstanding = mutationCalls.find(
				(c) => !c.settled && c.name === NAMES.ensureRoot,
			);
			if (outstanding) await refuseNext(NAMES.ensureRoot);
			await settle(30_000);
		}
		window.removeEventListener("recto:toast", onToast);

		// Unbounded, this re-sent immediately on every failure and raised a toast
		// each time — a hot loop against the server and a wall of notifications.
		const attempts = callsTo(NAMES.ensureRoot).length;
		expect(attempts).toBeGreaterThan(1);
		expect(attempts).toBeLessThanOrEqual(4);
		expect(toasts).toEqual([]);

		const retry = s.history.retryOpen;
		expect(retry).toBeTypeOf("function");
		await act(async () => retry?.());
		expect(callsTo(NAMES.ensureRoot)).toHaveLength(attempts + 1);
		expect(s.history.retryOpen).toBeNull();
		s.unmount();
	});

	it("T1: an acknowledged pointer move becomes saved", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.run(() => s.history.navigateTo(REMOTE));
		expect(s.syncStatus).toBe("unsynced");

		// A pointer move writes no markdown, so nothing else can report it saved:
		// the acknowledgement of the pointer write is the only signal there is.
		await respond(NAMES.updatePointer, {
			applied: true,
			currentNodeId: REMOTE,
			updatedAt: 4_000,
			pointerRevision: 5,
		});

		expect(s.syncStatus).toBe("saved");
		expect(s.history.currentNodeId).toBe(REMOTE);
		s.unmount();
	});

	it("T1: an acknowledged local commit becomes saved", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		const head = s.history.currentNodeId ?? ROOT;
		const after: ServerDoc = {
			currentNodeId: head,
			markdown: TYPED,
			updatedAt: 2_000,
			pointerRevision: 2,
			markdownHeadNodeId: head,
		};
		await respondAllRemaining({
			[NAMES.updateMarkdown]: OK_SAVE,
			[NAMES.commitEdit]: {
				committed: true,
				headNodeId: head,
				updatedAt: 2_000,
				pointerRevision: 2,
			},
		});
		s.render(after);

		// Pending until the server takes it, saved once it has — not stuck dirty.
		expect(s.syncStatus).toBe("saved");
		expect(loadDraft(DOC_ID)).toBeNull();
		s.unmount();
	});

	it("S4: an ensureRoot failure after unmount schedules nothing", async () => {
		const handle = fakeHandle();
		dagRows = []; // a legacy document with no root node
		const s = mountStudio(handle);

		const toasts: string[] = [];
		const onToast = (event: Event) => {
			toasts.push((event as CustomEvent<{ message: string }>).detail.message);
		};
		window.addEventListener("recto:toast", onToast);

		s.render(AT_ROOT);
		const sent = callsTo(NAMES.ensureRoot).length;
		expect(sent).toBe(1);

		// The pane goes away with the call still outstanding.
		s.unmount();
		const timersAfterUnmount = vi.getTimerCount();
		await refuseNext(NAMES.ensureRoot);

		// A rejection arriving after unmount has no timer to cancel — the cleanup
		// already ran — so without a binding token it SCHEDULES one, against a
		// hook that no longer exists.
		expect(vi.getTimerCount()).toBe(timersAfterUnmount);

		await settle(30_000);
		window.removeEventListener("recto:toast", onToast);
		expect(callsTo(NAMES.ensureRoot).length).toBe(sent);
		expect(toasts).toEqual([]);
	});

	it("S2: a stale host's acknowledgement never clears newer work", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const first = mountStudio(handle);
		first.render(AT_ROOT);

		// Commit A goes out and is never answered.
		first.type(TYPED);
		await settle(600);
		const inFlight = mutationCalls.filter((c) => !c.settled);
		expect(inFlight.length).toBeGreaterThan(0);

		// The document is closed and reopened: a new host, a new draft.
		first.unmount();
		const reopened = fakeHandle();
		const second = mountStudio(reopened);
		second.render(AT_ROOT);
		second.type("B, typed after reopening");
		await settle(600);
		const draftB = loadDraft(DOC_ID)?.markdown;
		expect(draftB).toBe("B, typed after reopening");

		// Now the old host's write finally comes back. Matched on text or on
		// "something is pending", it would clear B — work it has never seen.
		for (const call of inFlight) {
			call.settled = true;
			await act(async () => {
				call.resolve(
					call.name === NAMES.commitEdit
						? {
								committed: true,
								headNodeId: "a",
								updatedAt: 9_000,
								pointerRevision: 9,
							}
						: { updatedAt: 9_000, stale: false, headMoved: false },
				);
			});
		}

		expect(loadDraft(DOC_ID)?.markdown).toBe("B, typed after reopening");
		second.unmount();
	});

	it("S3: a draft typed past a failed pointer move is not projected away", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// Navigate to REMOTE; the pointer write is still in flight.
		s.run(() => s.history.navigateTo(REMOTE));

		// The writer types B on top of it and the grouping boundary closes, so
		// hasPendingDraft goes quiet — but B is still unacknowledged.
		s.type(`${REMOTE_TEXT} and then B`);
		await settle(600);

		// The pointer write fails. The server is still on the root.
		const pointerCall = mutationCalls.find(
			(c) => !c.settled && c.name === NAMES.updatePointer,
		);
		expect(pointerCall).toBeDefined();
		if (pointerCall) {
			pointerCall.settled = true;
			await act(async () => {
				pointerCall.reject(new Error("network"));
			});
		}
		await settle();

		// Reconciliation must not seed the root over B: B exists nowhere else.
		expect(handle.text).toBe(`${REMOTE_TEXT} and then B`);
		expect(loadDraft(DOC_ID)?.markdown).toBe(`${REMOTE_TEXT} and then B`);
		s.unmount();
	});

	it("Q1: an autosave acknowledgement never clears a draft it does not own", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		await settle(0);

		// Flush directly, before any grouping boundary, so the write under test
		// owns the pending id it will later be acknowledged against.
		s.type("A, saved by this host");
		s.run(() => {
			void s.sync.flushMarkdown();
		});
		const save = mutationCalls.find(
			(c) => !c.settled && c.name === NAMES.updateMarkdown,
		);
		expect(save).toBeDefined();

		// Another host in this tab writes a newer draft into the SHARED record
		// while this write is still out. The stored id is now someone else's work.
		saveDraft(DOC_ID, "B, from another host", "someone-elses-work");

		if (save) {
			save.settled = true;
			await act(async () => {
				save.resolve({ updatedAt: 2_000, stale: false, headMoved: false });
			});
		}

		// Matched on this host's in-memory id alone, the acknowledgement deleted
		// a draft it had never seen.
		expect(loadDraft(DOC_ID)?.markdown).toBe("B, from another host");
		s.unmount();
	});

	it("Q2: a projection that resolves a refused move clears its pending state", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.run(() => s.history.navigateTo(REMOTE));
		expect(s.syncStatus).toBe("unsynced");

		// The server refuses the move and keeps the root.
		await respond(NAMES.updatePointer, {
			applied: false,
			currentNodeId: ROOT,
			pointerRevision: 9,
		});
		await settle();

		// Reconciliation projects the head the server kept. That RESOLVES the
		// refused move: the pane used to show the server's head while the document
		// stayed unsynced and storage kept the target it had refused.
		expect(s.history.currentNodeId).toBe(ROOT);
		expect(s.syncStatus).toBe("saved");
		expect(loadDraft(DOC_ID)).toBeNull();
		s.unmount();
	});

	it("Q3: an unanswered commit holds its descendants back", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		const firstAttempt = mutationCalls.filter(
			(c) => c.name === NAMES.commitEdit,
		);
		expect(firstAttempt).toHaveLength(1);
		const clientMutationId = firstAttempt[0]?.args.clientMutationId;
		await settleSavesAhead();

		// The commit is still on the wire. A descendant sent now would chain off
		// a node the server may never have received.
		s.run(() => {
			s.history.commitProgrammatic(AI, { origin: "ai:grammar" });
		});
		await settle(30_000);
		expect(callsTo(NAMES.commitEdit)).toHaveLength(1);
		expectOneWriteInFlight();
		expect(s.history.hasPendingWrites).toBe(true);

		// Once the head lands, the descendant follows — and only then.
		const head = s.history.nodes.find((n) => n.nodeId !== ROOT)?.nodeId ?? ROOT;
		await ackHeadCommit(head, TYPED, 3_000, 2, [
			rootNode(),
			...s.history.nodes.filter((n) => n.nodeId !== ROOT),
		]);
		await settle(0);
		const sent = callsTo(NAMES.commitEdit);
		expect(sent).toHaveLength(2);
		expect(sent[0]?.args.clientMutationId).toBe(clientMutationId);
		// The server rejects a commit whose node does not descend from the head
		// it names, so every attempt must carry the SAME pairing.
		for (const attempt of sent) {
			const node = attempt.args.node as { parentNodeId: string | null };
			expect(attempt.args.expectedHeadNodeId).toBe(node.parentNodeId);
		}
		s.unmount();
	});

	it("Q4: reverting text never retires a pointer move", async () => {
		const handle = fakeHandle();
		// Two nodes carrying identical markdown: the root and a child of it.
		const twin: HistoryNode = {
			nodeId: "01TWINNODEIDENTICALTEXT00",
			parentNodeId: ROOT,
			patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
			snapshot: "",
			selection: null,
			origin: "other-device",
			createdAt: 2,
		};
		dagRows = [rootNode(), twin];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// Navigate to the twin. The text does not change, because both nodes hold
		// the same markdown — but the pointer move is still unacknowledged.
		s.run(() => s.history.navigateTo(twin.nodeId));
		expect(s.syncStatus).toBe("unsynced");

		// A flush now finds the text already matching what the server holds. That
		// proves a text draft was reverted; it proves nothing about the pointer,
		// and retiring it here lost an undo the server never took.
		s.run(() => {
			void s.sync.flushSync();
		});
		await settle(600);
		expect(s.syncStatus).not.toBe("saved");
		s.unmount();
	});

	it("Q6: an unanswered commit is pending, never saved", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();

		// The commit is outstanding. Nothing may call the document saved while it
		// is: the draft stays recoverable and the queue reports itself occupied.
		await settle(30_000);
		expect(s.history.hasPendingWrites).toBe(true);
		expect(s.history.blockedWrite).toBeNull();
		expect(s.syncStatus).not.toBe("saved");
		expect(loadDraft(DOC_ID)?.markdown).toBe(TYPED);
		s.unmount();
	});

	it("N1: an unanswered commit cannot overtake an undo made after it", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();

		// The commit is on the wire, unanswered, so it holds the head of the queue.
		const typedNode = s.history.currentNodeId ?? ROOT;

		// The writer undoes. Sent directly, this pointer move would land first and
		// then be reversed when the commit finally arrived.
		s.run(() => s.history.undo());
		expect(s.history.currentNodeId).toBe(ROOT);
		expect(callsTo(NAMES.updatePointer)).toEqual([]);
		await settle(2_000);
		expect(callsTo(NAMES.commitEdit)).toHaveLength(1);
		expectOneWriteInFlight();

		// The commit lands first, as the writer's own order demands...
		await ackHeadCommit(typedNode, TYPED, 3_000, 2, [
			rootNode(),
			...s.history.nodes.filter((n) => n.nodeId !== ROOT),
		]);

		// ...and only then the undo, so the undo is what stands.
		await settle();
		const pointerWrites = callsTo(NAMES.updatePointer);
		expect(pointerWrites.length).toBe(1);
		expect(pointerWrites[0]?.args.currentNodeId).toBe(ROOT);
		expect(s.history.currentNodeId).toBe(ROOT);
		s.unmount();
	});

	it("N1: a queued pointer move is stamped when it is sent", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();

		const queuedAt = Date.now();
		s.run(() => s.history.navigateTo(REMOTE));

		// Long enough that a timestamp taken at queue time would be stale against
		// writes the server accepted while this one waited.
		await settle(5_000);
		const head = s.history.nodes.find((n) => n.nodeId !== ROOT)?.nodeId ?? ROOT;
		await ackHeadCommit(head, TYPED, 6_000, 2, [
			rootNode(),
			remoteNode(),
			...s.history.nodes.filter((n) => n.nodeId !== ROOT),
		]);
		await settle();

		const move = lastCallTo(NAMES.updatePointer);
		expect(move).toBeDefined();
		expect(move?.args.updatedAt as number).toBeGreaterThan(queuedAt);
		s.unmount();
	});

	it("N2: unmount disposes the grouping controller before its timer fires", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		await settle(0);

		// Typed, with the grouping boundary still open.
		s.type(TYPED);
		const commitsBefore = callsTo(NAMES.commitEdit).length;
		const clearsBefore = removedKeys.length;

		s.unmount();
		const timersAfterUnmount = vi.getTimerCount();
		await settle(30_000);

		// Left armed, the idle timer fired after teardown: it published a recovery
		// id through a host that no longer exists and sent a commit for a document
		// the writer had already closed.
		expect(callsTo(NAMES.commitEdit).length).toBe(commitsBefore);
		expect(vi.getTimerCount()).toBeLessThanOrEqual(timersAfterUnmount);
		expect(removedKeys.slice(clearsBefore)).toEqual([]);
	});

	it("N3: an identical autosaved body never retires a node commit", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// The autosave stores this text first; the grouping boundary then closes
		// the same text into a node.
		s.type(TYPED);
		s.run(() => {
			void s.sync.flushSync();
		});
		await settle(600);
		await respond(NAMES.updateMarkdown, {
			updatedAt: 2_000,
			stale: false,
			headMoved: false,
		});
		await settle(0);

		// A later flush finds the body already matching. That says the DRAFT was
		// saved; it says nothing about whether the node landed.
		s.run(() => {
			void s.sync.flushSync();
		});
		await settle(600);

		expect(s.syncStatus).not.toBe("saved");
		expect(s.history.currentNodeId).not.toBe(ROOT);
		s.unmount();
	});

	it("N4: a pending pointer move survives a reload", async () => {
		const handle = fakeHandle();
		// A node whose text is identical to the root's. Navigating to it changes
		// no body at all, which is the whole difficulty: recovery cannot tell from
		// the text whether the move landed.
		const twin: HistoryNode = {
			nodeId: "01TWINNODEIDENTICALTEXT00",
			parentNodeId: ROOT,
			patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
			snapshot: "",
			selection: null,
			origin: "other-device",
			createdAt: 2,
		};
		dagRows = [rootNode(), twin];
		const first = mountStudio(handle);
		first.render(AT_ROOT);

		// Navigate; the write never lands, so the move is still pending.
		first.run(() => first.history.navigateTo(twin.nodeId));

		const stored = loadDraft(DOC_ID);
		expect(stored?.projectionKind).toBe("pointer");
		expect(stored?.pointerNodeId).toBe(twin.nodeId);
		expect(stored?.markdown).toBe("");
		first.unmount();
		// The old host's pointer write is STILL ON THE WIRE. Unmounting a React
		// tree does not cancel a mutation the shared Convex client already sent,
		// and a reload cannot prove the server stopped executing it — so it is
		// left outstanding and answered below, after the replacement has hydrated.
		const marker = mutationCalls.length;

		// Reload. The server is still on the root and the stored body is identical
		// to the server's, so judged by text alone recovery deleted the move
		// outright — an undo the server had never accepted, silently dropped.
		const reopened = fakeHandle();
		const second = mountStudio(reopened);
		second.render(AT_ROOT);
		await settle(0);

		expect(loadDraft(DOC_ID)?.pointerNodeId).toBe(twin.nodeId);

		// The recovered move is REPLAYED, at the target the writer left off on,
		// and it is a pointer write that goes out — not a markdown save.
		expect(second.history.currentNodeId).toBe(twin.nodeId);
		const replay = lastCallTo(NAMES.updatePointer);
		expect(replay?.args.currentNodeId).toBe(twin.nodeId);
		expect(callsSince(marker, NAMES.updatePointer)).toHaveLength(1);

		// Now the dead host's write lands, late. It belongs to a hook that no
		// longer exists, so it must settle nothing here — the replacement's own
		// work is still outstanding and still recoverable.
		await respond(NAMES.updatePointer, {
			applied: false,
			currentNodeId: ROOT,
			pointerRevision: 1,
		});
		await settle(0);
		expect(loadDraft(DOC_ID)?.pointerNodeId).toBe(twin.nodeId);
		expect(second.syncStatus).not.toBe("saved");

		// Settling the automatic markdown save is where the loss used to happen:
		// its success retired the recovered POINTER id, deleted the record and
		// reported "Saved" for a move the server had never taken.
		await settleSavesAhead(2_500);
		await settle(600);
		expect(loadDraft(DOC_ID)?.pointerNodeId).toBe(twin.nodeId);
		expect(second.syncStatus).not.toBe("saved");

		// Only the move's own acknowledgement retires it.
		await respond(
			NAMES.updatePointer,
			{
				applied: true,
				currentNodeId: twin.nodeId,
				updatedAt: 3_000,
				pointerRevision: 2,
			},
			{
				server: {
					currentNodeId: twin.nodeId,
					markdown: "",
					updatedAt: 3_000,
					pointerRevision: 2,
					markdownHeadNodeId: twin.nodeId,
				},
			},
		);
		await settle();
		expect(loadDraft(DOC_ID)).toBeNull();
		expect(second.syncStatus).toBe("saved");
		second.unmount();
	});

	it("M1: a second version tag waits for the first to answer", async () => {
		const toasts: string[] = [];
		const onToast = (event: Event) => {
			toasts.push((event as CustomEvent<{ message: string }>).detail.message);
		};
		window.addEventListener("recto:toast", onToast);
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		await settle(0);
		await settleSavesAhead();

		// Two tags in quick succession. Re-entering the pump on the second one
		// sent the FIRST a second time, and versions.create is not idempotent —
		// the same label was inserted twice.
		s.run(() => {
			void s.history.tagVersion("v1");
			void s.history.tagVersion("v2");
		});
		await settle(0);
		expect(callsTo(NAMES.createVersion)).toHaveLength(1);
		expect(lastCallTo(NAMES.createVersion)?.args.label).toBe("v1");
		expectOneWriteInFlight();
		expect(toasts).toEqual([]);

		await respond(NAMES.createVersion, null);
		await settle(0);
		const sent = callsTo(NAMES.createVersion);
		expect(sent).toHaveLength(2);
		expect(sent.map((c) => c.args.label)).toEqual(["v1", "v2"]);
		expect(toasts).toEqual(['Added "v1" to History.']);
		window.removeEventListener("recto:toast", onToast);
		s.unmount();
	});

	it("M1/M2: a refused commit is sent once and schedules no retry", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();
		expect(callsTo(NAMES.commitEdit)).toHaveLength(1);

		// The server ran the function and refused it. Convex retries offline and
		// internal failures itself, so this is an application error: the same
		// arguments can never start succeeding, and re-sending them looped for
		// ever with everything behind it stuck.
		const timersBefore = vi.getTimerCount();
		await refuseNext(NAMES.commitEdit, "Server Error: document too large");
		expect(vi.getTimerCount()).toBeLessThanOrEqual(timersBefore);

		await settle(60_000);
		expect(callsTo(NAMES.commitEdit)).toHaveLength(1);
		expect(s.history.blockedWrite?.kind).toBe("commit");
		expect(s.history.blockedWrite?.message).toContain("too large");
		// Terminal, but never a loss: the text stays on screen, dirty, and in the
		// recovery record.
		expect(handle.text).toBe(TYPED);
		expect(loadDraft(DOC_ID)?.markdown).toBe(TYPED);
		expect(s.syncStatus).not.toBe("saved");
		expect(
			displaySyncStatus({
				status: s.syncStatus,
				hasPendingWrites: s.history.hasPendingWrites,
				blocked: s.history.blockedWrite !== null,
			}),
		).toBe("unresolved");
		s.unmount();
	});

	it("M2: resolving a refused commit keeps the text and re-syncs the head", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();
		await refuseNext(NAMES.commitEdit, "Server Error: refused", "too_large");
		expect(s.history.blockedWrite?.terminal).toBe(true);
		const refusedIds = callsTo(NAMES.commitEdit).map(
			(c) => c.args.clientMutationId,
		);
		expect(refusedIds).toHaveLength(1);

		// The writer's way out. Their words survive; only the refused transition
		// is given up, and the document goes back onto the head the server has.
		s.run(() => s.history.resolveBlockedWrite());
		expect(s.history.blockedWrite).toBeNull();
		expect(handle.text).toBe(TYPED);

		// The text goes out again at once: a NEW commit, with a NEW id, parented
		// on the head the server actually holds. Asserting only `lastCallTo` let a
		// missing re-commit pass, because the refused call still matched.
		const after = callsTo(NAMES.commitEdit);
		expect(after).toHaveLength(2);
		const retry = after[1];
		expect(retry?.args.clientMutationId).not.toBe(refusedIds[0]);
		expect(retry?.args.expectedHeadNodeId).toBe(ROOT);
		expect(retry?.args.markdown).toBe(TYPED);
		expect(refusedIds).not.toContain(s.history.currentNodeId);
		// The node the server never received is gone from the tree. Left there it
		// still shows in the history panel, and clicking it sends a pointer to a
		// node the server does not have — blocking the document all over again.
		expect(s.history.nodes.map((n) => n.nodeId)).toEqual([
			ROOT,
			retry?.args.clientMutationId,
		]);
		s.unmount();
	});

	it("L2: discard summary tracks work queued after the write blocks", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// The dialog opens for one refused commit.
		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();
		await refuseNext(NAMES.commitEdit, "Server Error: refused", "too_large");
		expect(s.history.blockedWrite?.discards).toEqual({
			commits: 1,
			aiCommits: 0,
			pointers: 0,
			versions: 0,
		});

		// Editing stays enabled while blocked. Each new write must update the
		// confirmation before Discard can clear it.
		s.run(() => {
			s.history.commitProgrammatic(AI, { origin: "ai:grammar" });
			void s.history.tagVersion("Chapter one");
			s.history.undo();
		});

		const blocked = s.history.blockedWrite;
		expect(blocked?.discards).toEqual({
			commits: 2,
			aiCommits: 1,
			pointers: 1,
			versions: 1,
		});

		const unsent = s.history.nodes.map((n) => n.nodeId).slice(1);
		expect(unsent).toHaveLength(2);
		s.run(() => s.history.resolveBlockedWrite());
		// Every unsent node is out of the tree, not just the refused one. Only the
		// text on the screen goes out again.
		const left = s.history.nodes.map((n) => n.nodeId);
		expect(left).toHaveLength(2);
		expect(left.filter((id) => unsent.includes(id))).toEqual([]);
		expect(outstanding().map(({ args }) => args.markdown)).toEqual([TYPED]);
		s.unmount();
	});

	it("L2: discarding an identical-text pointer move clears storage and stays cleared", async () => {
		const handle = fakeHandle();
		// Two nodes with the same markdown: a move between them changes no text,
		// so the final `record()` is a no-op and nothing else would ever clear the
		// recovery copy — the next reload replayed the move just discarded.
		const twin: HistoryNode = {
			nodeId: "01TWINNODEIDENTICALTEXT00",
			parentNodeId: ROOT,
			patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
			snapshot: "",
			selection: null,
			origin: "other-device",
			createdAt: 2,
		};
		dagRows = [rootNode(), twin];
		const first = mountStudio(handle);
		first.render(AT_ROOT);
		first.run(() => first.history.navigateTo(twin.nodeId));
		await refuseNext(
			NAMES.updatePointer,
			"Unknown currentNodeId",
			"unknown_node",
		);
		expect(first.history.blockedWrite?.kind).toBe("pointer");

		first.run(() => first.history.resolveBlockedWrite());
		await settle(0);
		expect(first.history.currentNodeId).toBe(ROOT);
		expect(first.syncStatus).toBe("saved");
		expect(loadDraft(DOC_ID)).toBeNull();
		first.unmount();
		const marker = mutationCalls.length;

		// And it stays gone: the reload has nothing to replay.
		const second = mountStudio(fakeHandle());
		second.render(AT_ROOT);
		await settle(0);
		expect(loadDraft(DOC_ID)).toBeNull();
		expect(second.history.currentNodeId).toBe(ROOT);
		expect(callsSince(marker, NAMES.updatePointer)).toHaveLength(0);
		second.unmount();
	});

	it("L1: an exhausted OCC conflict is retryable, not a refusal", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();
		const firstId = lastCallTo(NAMES.commitEdit)?.args.clientMutationId;

		// Convex retries an OCC conflict only a few times, then surfaces a plain
		// write-conflict error. Treating that as terminal freezes a healthy
		// document and offers the writer only a destructive way out.
		await stumbleNext(NAMES.commitEdit);
		expect(s.history.blockedWrite?.terminal).toBe(false);
		expect(s.history.hasPendingWrites).toBe(true);
		expect(loadDraft(DOC_ID)?.markdown).toBe(TYPED);
		// Still not re-sent on its own — the writer decides.
		await settle(60_000);
		expect(callsTo(NAMES.commitEdit)).toHaveLength(1);

		// Retry sends the SAME call, which the server answers idempotently.
		s.run(() => s.history.retryBlockedWrite());
		await settle(0);
		const retried = callsTo(NAMES.commitEdit);
		expect(retried).toHaveLength(2);
		expect(retried[1]?.args.clientMutationId).toBe(firstId);

		const head = s.history.nodes.find((n) => n.nodeId !== ROOT)?.nodeId ?? ROOT;
		await ackHeadCommit(head, TYPED, 3_000, 2, [
			rootNode(),
			...s.history.nodes.filter((n) => n.nodeId !== ROOT),
		]);
		await settle();
		expect(s.history.blockedWrite).toBeNull();
		expect(s.history.hasPendingWrites).toBe(false);
		expect(s.syncStatus).toBe("saved");
		s.unmount();
	});

	it("L1: an expired token is retryable even though it carries a code", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();
		// A short-lived Clerk token can expire between queued writes. It is a
		// coded refusal, but the same call succeeds once the token refreshes, so
		// classifying by "has a code" would freeze the document for a blip.
		await refuseNext(NAMES.commitEdit, "Unauthenticated", "unauthenticated");
		expect(s.history.blockedWrite?.code).toBe("unauthenticated");
		expect(s.history.blockedWrite?.terminal).toBe(false);
		s.unmount();
	});

	it("L1: a rate limit is honoured rather than retried immediately", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();
		// The Convex rate limiter throws a ConvexError carrying `retryAfter` and
		// NO refusal code: explicitly retryable, and it says when.
		await stumbleNext(NAMES.commitEdit, "Rate limited", { retryAfter: 5_000 });
		expect(s.history.blockedWrite?.terminal).toBe(false);
		expect(s.history.blockedWrite?.retryAfterMs).toBe(5_000);

		s.run(() => s.history.retryBlockedWrite());
		await settle(1_000);
		expect(callsTo(NAMES.commitEdit)).toHaveLength(1);
		await settle(5_000);
		expect(callsTo(NAMES.commitEdit)).toHaveLength(2);
		s.unmount();
	});

	it("L3: a queued move compares against the revision it was made at", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: ROOT,
			markdown: "",
			updatedAt: 1_000,
			pointerRevision: 4,
			markdownHeadNodeId: ROOT,
		});
		await settle(0);

		// Something of ours is already on the wire, so the move queues behind it.
		s.type(TYPED);
		await settle(600);
		await settleSavesAhead();
		s.run(() => s.history.navigateTo(REMOTE));
		expect(callsTo(NAMES.updatePointer)).toHaveLength(0);

		// Another device accepts a review: the head moves and the revision goes to
		// 5. Our own move is still pending, so this observation is IGNORED — and
		// it must not become the expectation the queued move compares against, or
		// the move passes the CAS and silently reverses the accept.
		const ACCEPTED = "01ACCEPTEDREVIEWNODE00000";
		s.render({
			currentNodeId: ACCEPTED,
			markdown: "reviewed",
			updatedAt: 2_000,
			pointerRevision: 5,
			markdownHeadNodeId: ACCEPTED,
		});
		await settle();

		// Let the commit ahead of it land, so the move finally goes out.
		const head = s.history.nodes.find((n) => n.nodeId !== ROOT)?.nodeId ?? ROOT;
		await respond(NAMES.commitEdit, {
			committed: false,
			remoteHeadNodeId: ACCEPTED,
			remotePointerRevision: 5,
		});
		void head;
		await settle();

		const move = lastCallTo(NAMES.updatePointer);
		expect(move?.args.expectedPointerRevision).toBe(4);
		s.unmount();
	});

	it("M2: a refused version tag reports itself and releases the writes behind it", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		await settle(0);
		await settleSavesAhead();

		const toasts: string[] = [];
		const onToast = (event: Event) => {
			toasts.push((event as CustomEvent<{ message: string }>).detail.message);
		};
		window.addEventListener("recto:toast", onToast);

		s.run(() => {
			void s.history.tagVersion("v1");
			void s.history.tagVersion("v2");
		});
		await settle(0);
		await refuseNext(NAMES.createVersion, "Server Error: unknown node");
		await settle(0);
		window.removeEventListener("recto:toast", onToast);

		// A label names no text and nothing chains off it, so its refusal is
		// reported and the queue moves on. Holding for it stranded unrelated
		// later writes behind a version name.
		expect(toasts).toEqual(['"v1" was not added to History. Try again.']);
		expect(s.history.blockedWrite).toBeNull();
		expect(callsTo(NAMES.createVersion)).toHaveLength(2);
		expect(lastCallTo(NAMES.createVersion)?.args.label).toBe("v2");
		s.unmount();
	});

	it("M4: a pointer move compares revisions, not the browser clock", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		// A browser clock far behind the server's own timestamps. Under the old
		// last-write-wins rule this move loses to `doc.updatedAt` immediately.
		vi.setSystemTime(0);
		const AHEAD: ServerDoc = {
			currentNodeId: ROOT,
			markdown: "",
			updatedAt: 9_000_000_000_000,
			pointerRevision: 4,
			markdownHeadNodeId: ROOT,
		};
		s.render(AHEAD);
		await settle(0);

		s.run(() => s.history.navigateTo(REMOTE));
		const move = lastCallTo(NAMES.updatePointer);
		expect(Number(move?.args.updatedAt)).toBeLessThan(AHEAD.updatedAt);
		// The revision the client last observed, which is what the server now
		// compares against instead.
		expect(move?.args.expectedPointerRevision).toBe(4);

		await respond(
			NAMES.updatePointer,
			{
				applied: true,
				currentNodeId: REMOTE,
				updatedAt: 9_000_000_001_000,
				pointerRevision: 5,
			},
			{
				server: {
					currentNodeId: REMOTE,
					markdown: REMOTE_TEXT,
					updatedAt: 9_000_000_001_000,
					pointerRevision: 5,
					markdownHeadNodeId: REMOTE,
				},
			},
		);
		await settle();
		expect(s.history.currentNodeId).toBe(REMOTE);
		s.unmount();
	});

	it("M4: an earlier markdown write landing first does not lose the pointer move", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		vi.setSystemTime(0);
		s.render({
			currentNodeId: ROOT,
			markdown: "",
			updatedAt: 1_000,
			pointerRevision: 3,
			markdownHeadNodeId: ROOT,
		});
		await settle(0);

		// An autosave is already ahead of the pointer in Convex's ordered queue.
		// It executes first and stamps `doc.updatedAt` with a server clock — which
		// the pointer's own `Date.now()` is then behind.
		s.type(TYPED);
		s.run(() => {
			void s.sync.flushSync();
		});
		await settle(600);
		await respond(
			NAMES.updateMarkdown,
			{ updatedAt: 8_000_000_000_000, stale: false, headMoved: false },
			{
				server: {
					currentNodeId: ROOT,
					markdown: TYPED,
					updatedAt: 8_000_000_000_000,
					pointerRevision: 3,
					markdownHeadNodeId: ROOT,
				},
			},
		);
		await settleSavesAhead(8_000_000_000_000);
		// Let the typed node land so the navigation is not queued behind it.
		const typedNode = s.history.currentNodeId ?? ROOT;
		if (typedNode !== ROOT) {
			await ackHeadCommit(typedNode, TYPED, 8_000_000_001_000, 4, [
				rootNode(),
				remoteNode(),
				...s.history.nodes.filter((n) => n.nodeId !== ROOT),
			]);
		}
		await settleSavesAhead(8_000_000_001_000);

		s.run(() => s.history.navigateTo(REMOTE));
		await settle(0);
		const move = lastCallTo(NAMES.updatePointer);
		expect(move).toBeDefined();
		// The markdown write moved `updatedAt` far past this client's clock; the
		// revision it compares against is untouched by it.
		expect(Number(move?.args.updatedAt)).toBeLessThan(8_000_000_000_000);
		expect(move?.args.expectedPointerRevision).toBe(4);
		s.unmount();
	});

	it("M4: a refused compare-and-set reconciles to the head the server returned", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		await settle(0);

		s.run(() => s.history.navigateTo(REMOTE));
		expect(s.history.currentNodeId).toBe(REMOTE);

		// Another device got there first, so our expected revision is stale.
		await respond(NAMES.updatePointer, {
			applied: false,
			currentNodeId: ROOT,
			pointerRevision: 7,
		});
		await settle();

		// The projection path takes us back to the head the server kept, and the
		// refused move is resolved rather than left dirty for ever.
		expect(s.history.currentNodeId).toBe(ROOT);
		expect(s.projectedMarkdown).toBe("");
		expect(s.syncStatus).toBe("saved");
		expect(loadDraft(DOC_ID)).toBeNull();

		// The next move compares against the revision the refusal reported.
		s.run(() => s.history.navigateTo(REMOTE));
		expect(lastCallTo(NAMES.updatePointer)?.args.expectedPointerRevision).toBe(
			7,
		);
		s.unmount();
	});

	it("M5: a queued version tag is never reported as saved", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		await settle(0);
		await settleSavesAhead();
		expect(s.syncStatus).toBe("saved");

		// A version creates no pending projection of its own, so the autosave's
		// status kept saying "Saved" while the version was still uncreated.
		s.run(() => {
			void s.history.tagVersion("Chapter one");
		});
		await settle(0);
		expect(s.history.hasPendingWrites).toBe(true);
		expect(
			displaySyncStatus({
				status: s.syncStatus,
				hasPendingWrites: s.history.hasPendingWrites,
				blocked: s.history.blockedWrite !== null,
			}),
		).toBe("unsynced");

		await respond(NAMES.createVersion, null);
		await settle(0);
		expect(s.history.hasPendingWrites).toBe(false);
		expect(
			displaySyncStatus({
				status: s.syncStatus,
				hasPendingWrites: s.history.hasPendingWrites,
				blocked: s.history.blockedWrite !== null,
			}),
		).toBe("saved");
		s.unmount();
	});

	it("M3: a recovered pointer move the server already took is cleared", async () => {
		const handle = fakeHandle();
		const twin: HistoryNode = {
			nodeId: "01TWINNODEIDENTICALTEXT00",
			parentNodeId: ROOT,
			patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
			snapshot: "",
			selection: null,
			origin: "other-device",
			createdAt: 2,
		};
		dagRows = [rootNode(), twin];
		const first = mountStudio(handle);
		first.render(AT_ROOT);
		first.run(() => first.history.navigateTo(twin.nodeId));
		expect(loadDraft(DOC_ID)?.pointerNodeId).toBe(twin.nodeId);
		first.unmount();
		const marker = mutationCalls.length;

		// The move DID land; only its answer was lost. Recovery has to judge that
		// against the head the SERVER is on — it used to be handed this device's
		// own head, which is still null while recovery runs, so the check never
		// fired and the move was replayed for ever.
		const second = mountStudio(fakeHandle());
		second.render({
			currentNodeId: twin.nodeId,
			markdown: "",
			updatedAt: 3_000,
			pointerRevision: 2,
			markdownHeadNodeId: twin.nodeId,
		});
		await settle(0);

		expect(loadDraft(DOC_ID)).toBeNull();
		expect(callsSince(marker, NAMES.updatePointer)).toHaveLength(0);
		expect(second.history.currentNodeId).toBe(twin.nodeId);
		second.unmount();
	});

	it("M3: a recovered pointer move whose target never landed keeps its text", async () => {
		const handle = fakeHandle();
		const ghost: HistoryNode = {
			nodeId: "01GHOSTNODENEVERLANDED000",
			parentNodeId: ROOT,
			patch: JSON.stringify({ from: 0, to: 0, insert: TYPED }),
			snapshot: TYPED,
			selection: null,
			origin: "test-device",
			createdAt: 2,
		};
		dagRows = [rootNode(), ghost];
		const first = mountStudio(handle);
		first.render(AT_ROOT);
		first.run(() => first.history.navigateTo(ghost.nodeId));
		expect(loadDraft(DOC_ID)?.pointerNodeId).toBe(ghost.nodeId);
		first.unmount();
		// Left on the wire, as an unmount really does leave it.
		const marker = mutationCalls.length;

		// The commit that would have created the target never landed, so on the
		// reload the node is not in the DAG at all and nobody can apply the move.
		// What survives is the TEXT: the record is demoted to a plain draft rather
		// than left claiming a move nothing could ever retire.
		dagRows = [rootNode()];
		const reopened = fakeHandle();
		const second = mountStudio(reopened);
		second.render(AT_ROOT);
		await settle(0);

		expect(reopened.text).toBe(TYPED);
		expect(loadDraft(DOC_ID)?.projectionKind).toBe("draft");
		expect(loadDraft(DOC_ID)?.pointerNodeId).toBeUndefined();
		// No pointer write is invented for a node the server has never heard of.
		expect(callsSince(marker, NAMES.updatePointer)).toHaveLength(0);
		expect(second.history.currentNodeId).toBe(ROOT);

		// The dead host's move lands late, refused. It must not resurrect the
		// demotion decision this host already made.
		await respond(NAMES.updatePointer, {
			applied: false,
			currentNodeId: ROOT,
			pointerRevision: 1,
		});
		await settle(0);
		expect(loadDraft(DOC_ID)?.projectionKind).toBe("draft");

		// And the text is saved as ordinary work rather than sitting unsynced for
		// ever behind a dead move.
		await settle(600);
		expect(lastCallTo(NAMES.commitEdit)?.args.markdown).toBe(TYPED);
		second.unmount();
	});

	it("M3: a markdown save never retires a pointer move stuck behind a refused write", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		s.run(() => {
			void s.sync.flushSync();
		});
		await settle(600);
		await settleSavesAhead();
		// The commit is refused, so the queue is terminal and nothing behind it
		// can be sent — including the pointer move the writer makes next.
		await refuseNext(NAMES.commitEdit, "Server Error: refused");
		s.run(() => s.history.undo());
		expect(s.history.currentNodeId).toBe(ROOT);
		expect(callsTo(NAMES.updatePointer)).toHaveLength(0);
		expect(loadDraft(DOC_ID)?.projectionKind).toBe("pointer");

		// The autosave still runs, and it carries the POINTER work's id because
		// that is what is pending. Its success proves the text reached the server;
		// it proves nothing about the move, and retiring it here deleted the
		// recovery record and reported "Saved" for a move nobody had sent.
		s.run(() => {
			void s.sync.flushSync();
		});
		await settle(0);
		const save = mutationCalls.find(
			(c) => !c.settled && c.name === NAMES.updateMarkdown,
		);
		expect(save).toBeDefined();
		await respond(
			NAMES.updateMarkdown,
			{ updatedAt: 4_000, stale: false, headMoved: false },
			{
				server: {
					currentNodeId: ROOT,
					markdown: "",
					updatedAt: 4_000,
					pointerRevision: 1,
					markdownHeadNodeId: ROOT,
				},
			},
		);
		await settle(600);

		expect(loadDraft(DOC_ID)?.projectionKind).toBe("pointer");
		expect(loadDraft(DOC_ID)?.pointerNodeId).toBe(ROOT);
		expect(s.syncStatus).not.toBe("saved");
		s.unmount();
	});

	it("M4: a move made after another device's compares against their revision", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render({
			currentNodeId: ROOT,
			markdown: "",
			updatedAt: 1_000,
			pointerRevision: 4,
			markdownHeadNodeId: ROOT,
		});
		await settle(0);

		// The other device moves the head. Nothing of ours is in flight, so this
		// observation is simply adopted.
		s.render({
			currentNodeId: REMOTE,
			markdown: REMOTE_TEXT,
			updatedAt: 2_000,
			pointerRevision: 5,
			markdownHeadNodeId: REMOTE,
		});
		await settle();
		expect(s.history.currentNodeId).toBe(REMOTE);

		// Our next move must compare against what we have SEEN, not against the
		// revision we hydrated on — the server would refuse the stale one, and the
		// writer's undo would vanish for no reason they could observe.
		s.run(() => s.history.navigateTo(ROOT));
		expect(lastCallTo(NAMES.updatePointer)?.args.expectedPointerRevision).toBe(
			5,
		);
		s.unmount();
	});

	it("still gives the recorded text while a remote head is queued", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		s.render({
			currentNodeId: REMOTE,
			markdown: REMOTE_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
		});
		await settle();
		s.run(() => {
			handle.text = "Typed.";
			s.history.recordChange();
			s.history.flush();
		});
		expect(s.history.getHeadNodeId()).toBeNull();
		expect(s.history.getRecordedText()).toBe("Typed.");
		s.unmount();
	});

	it("X4: a newer observation of our own head clears a stale queued pointer", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// R@2 arrives but its node has not synced, so it sits in the queue.
		s.render({
			currentNodeId: REMOTE,
			markdown: REMOTE_TEXT,
			updatedAt: 2_000,
			pointerRevision: 2,
		});
		await settle();
		expect(s.history.currentNodeId).toBe(ROOT);
		// Autosave stands down while a remote head is outstanding.
		expect(s.history.getHeadNodeId()).toBeNull();

		// H@3: the other device moved back to the head we are already on. The
		// queued R@2 is now stale and must be replaced, not left waiting.
		s.render({
			currentNodeId: ROOT,
			markdown: "",
			updatedAt: 3_000,
			pointerRevision: 3,
		});
		await settle();

		expect(s.history.currentNodeId).toBe(ROOT);
		expect(s.history.getHeadNodeId()).toBe(ROOT);
		s.unmount();
	});

	it("hydrates against a row that predates pointerRevision", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		// documents.get reports 0 for rows written before the field existed.
		s.render({
			currentNodeId: ROOT,
			markdown: "",
			updatedAt: 1_000,
			pointerRevision: 0,
		});
		expect(s.history.currentNodeId).toBe(ROOT);

		// The first pointer write anywhere bumps it to 1, which must still read as
		// newer than the 0 this client hydrated on.
		dagRows = [rootNode(), remoteNode()];
		s.render({
			currentNodeId: REMOTE,
			markdown: REMOTE_TEXT,
			updatedAt: 2_000,
			pointerRevision: 1,
		});
		await settle();

		expect(s.history.currentNodeId).toBe(REMOTE);
		expect(handle.text).toBe(REMOTE_TEXT);
		s.unmount();
	});

	it("a mode switch flushing history then markdown in one tick sends the new head", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		// Let the open-document flush finish, so the mode switch is not merely
		// queued behind it.
		await settle(0);

		s.type(TYPED);

		// What switching lens does: close the open node, then push the text. Both
		// synchronously, before React re-renders — so a head read from rendered
		// state would still name the root.
		s.run(() => {
			s.history.flush();
			void s.sync.flushMarkdown();
		});

		const newHead = s.history.currentNodeId;
		expect(newHead).not.toBe(ROOT);
		const save = lastCallTo(NAMES.updateMarkdown);
		expect(save?.args.expectedHeadNodeId).toBe(newHead);
		s.unmount();
	});

	it("cuts a node for a writer who never pauses, so nothing stays device-only", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		// A continuous typist: every keystroke inside the 500ms grouping window,
		// so no idle boundary ever fires.
		for (let i = 1; i <= 40; i++) {
			s.type("x".repeat(i));
			await settle(200);
		}

		// Without a maximum grouping lifetime this text would live only in
		// documents.markdown, and a head divergence would have no branch to keep.
		expect(callsTo(NAMES.commitEdit).length).toBeGreaterThan(0);
		s.unmount();
	});

	it("does not let an A -> B -> A response settle the wrong move", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode(), remoteNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.run(() => s.history.navigateTo(REMOTE));
		s.run(() => s.history.navigateTo(ROOT));
		s.run(() => s.history.navigateTo(REMOTE));
		expect(s.history.currentNodeId).toBe(REMOTE);
		// One at a time: the second and third moves wait behind the first.
		expect(callsTo(NAMES.updatePointer).length).toBe(1);
		expect(lastCallTo(NAMES.updatePointer)?.args.currentNodeId).toBe(REMOTE);

		// The FIRST navigate answers, refused, naming ROOT as the winner. Settling
		// by node id would apply that to the third move (same node), queue ROOT,
		// and walk the pointer off the node the writer just chose.
		await respond(NAMES.updatePointer, {
			applied: false,
			currentNodeId: ROOT,
			pointerRevision: 9,
		});
		await settle();

		expect(s.history.currentNodeId).toBe(REMOTE);
		// And the queue carries on in the writer's own order, rather than the
		// refusal of the first move standing in for the third.
		expect(callsTo(NAMES.updatePointer).length).toBe(2);
		expect(lastCallTo(NAMES.updatePointer)?.args.currentNodeId).toBe(ROOT);
		s.unmount();
	});

	it("sends the head it is committing onto with every edit", async () => {
		const handle = fakeHandle();
		dagRows = [rootNode()];
		const s = mountStudio(handle);
		s.render(AT_ROOT);

		s.type(TYPED);
		await settle(600);
		expect(lastCallTo(NAMES.commitEdit)?.args.expectedHeadNodeId).toBe(ROOT);
		const typedNodeId = s.history.currentNodeId ?? ROOT;

		// The AI commit is a descendant, so the typed node has to land first.
		await ackHeadCommit(typedNodeId, TYPED, 2_000, 2, [
			rootNode(),
			...s.history.nodes.filter((n) => n.nodeId !== ROOT),
		]);

		s.run(() => {
			s.history.commitProgrammatic(AI, { origin: "ai:grammar" });
		});
		const second = lastCallTo(NAMES.commitEdit);
		expect(second?.args.expectedHeadNodeId).toBe(typedNodeId);
		expect(second?.args.markdown).toBe(AI);
		s.unmount();
	});

	it("replays keystrokes typed before the DAG query resolved", async () => {
		const handle = fakeHandle();
		dagRows = undefined;
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		expect(s.history.currentNodeId).toBeNull();

		s.type(TYPED);

		dagRows = [rootNode()];
		s.render(AT_ROOT);

		// Held as an open draft on the root, so continued typing merges into one
		// node rather than being forced into its own; the boundary closes it.
		expect(handle.text).toBe(TYPED);
		await settle(600);
		expect(s.history.currentNodeId).not.toBe(ROOT);
		expect(lastCallTo(NAMES.commitEdit)?.args.markdown).toBe(TYPED);
		s.unmount();
	});

	it("drops pre-hydration keystrokes the seed clobbered, rather than committing a node the editor never showed", () => {
		const handle = fakeHandle();
		const FROM_SERVER = "Text this document already had on the server.";
		const seeded: ServerDoc = {
			currentNodeId: ROOT,
			markdown: FROM_SERVER,
			updatedAt: 1_000,
			pointerRevision: 1,
		};
		dagRows = undefined;
		const s = mountStudio(handle);
		s.render(seeded);

		s.type("typed before anything had loaded");

		// use-document-sync seeds the server markdown, overwriting what was typed.
		s.run(() => handle.seed(FROM_SERVER, { programmatic: true }));

		dagRows = [rootNode(FROM_SERVER)];
		s.render(seeded);

		expect(s.history.currentNodeId).toBe(ROOT);
		expect(callsTo(NAMES.commitEdit)).toEqual([]);
		s.unmount();
	});
});

describe("unsaved text survives (ADR-41)", () => {
	const SERVER_CLOCK_AHEAD = 9_000_000_000_000;
	const FULL = "First sentence. Second sentence. Third.";

	beforeEach(() => {
		(
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT = true;
		mutationCalls.length = 0;
		dagRows = [rootNode()];
		renderServer = null;
		installLocalStorage();
		vi.useFakeTimers();
	});

	function sentNode(call: MutationCall | undefined): HistoryNode {
		if (!call) throw new Error("no commit was sent");
		return call.args.node as HistoryNode;
	}

	function serverAt(node: HistoryNode, markdown: string): ServerDoc {
		return {
			currentNodeId: node.nodeId,
			markdown,
			updatedAt: SERVER_CLOCK_AHEAD,
			pointerRevision: 2,
			markdownHeadNodeId: node.nodeId,
		};
	}

	async function typeThreeSentences() {
		const s = mountStudio(fakeHandle());
		s.render(AT_ROOT);
		for (const text of [
			"First sentence.",
			"First sentence. Second sentence.",
			FULL,
		]) {
			s.type(text);
			await settle();
		}
		return s;
	}

	it("F2: queued edits are still there after a switch, whatever the server clock says", async () => {
		const first = await typeThreeSentences();
		const landed = sentNode(callsTo(NAMES.commitEdit)[0]);
		first.unmount();

		dagRows = [rootNode(), landed];
		const reopened = fakeHandle();
		const second = mountStudio(reopened);
		second.render(serverAt(landed, "First sentence."));
		await settle();

		expect(reopened.text).toBe(FULL);
		expect(second.syncStatus).not.toBe("saved");
		expect(second.sync.draftConflict).toBeNull();
		const resent = lastCallTo(NAMES.commitEdit);
		expect(resent?.args.markdown).toBe(FULL);
		expect(resent?.args.expectedHeadNodeId).toBe(landed.nodeId);
		second.unmount();
	});

	it("F2: a write from before the switch that lands late does not replace newer text", async () => {
		const first = await typeThreeSentences();
		first.unmount();
		const reopened = fakeHandle();
		const second = mountStudio(reopened);
		second.render(AT_ROOT);
		await settle();
		expect(reopened.text).toBe(FULL);

		const [late, resent] = callsTo(NAMES.commitEdit).map(sentNode);
		if (!late || !resent) throw new Error("both hosts should have committed");
		const head = serverAt(late, "First sentence.");
		await settleSavesAhead();
		await respond(
			NAMES.commitEdit,
			{
				committed: true,
				headNodeId: late.nodeId,
				updatedAt: head.updatedAt,
				pointerRevision: 2,
			},
			{ server: head, dag: [rootNode(), late] },
		);
		await settleSavesAhead();
		await respond(
			NAMES.commitEdit,
			{
				committed: false,
				diverged: true,
				remoteHeadNodeId: late.nodeId,
				remotePointerRevision: 2,
			},
			{ dag: [rootNode(), late, resent] },
		);
		await settle();

		expect(reopened.text).toBe(FULL);
		const move = lastCallTo(NAMES.updatePointer);
		expect(move?.args.currentNodeId).toBe(resent.nodeId);
		expect(move?.args.expectedPointerRevision).toBe(2);
		second.unmount();
	});

	it("F2: a draft another device overtook becomes a branch, and is kept until the server has it", async () => {
		const first = mountStudio(fakeHandle());
		first.render(AT_ROOT);
		first.type("Typed on this device.");
		first.unmount();

		mutationCalls.length = 0;
		dagRows = [rootNode(), remoteNode()];
		const reopened = fakeHandle();
		const second = mountStudio(reopened);
		second.render(serverAt(remoteNode(), REMOTE_TEXT));
		await settle();

		expect(reopened.text).toBe(REMOTE_TEXT);
		expect(second.history.hasPendingWrites).toBe(true);
		const branch = lastCallTo(NAMES.appendNode);
		expect(branch?.args.parentNodeId).toBe(ROOT);
		expect(second.sync.draftConflict).toEqual({
			kind: "in-history",
			nodeId: branch?.args.nodeId,
		});
		second.run(() => second.sync.dismissDraftConflict());
		expect(second.sync.draftConflict).toBeNull();
		expect(second.history.materializeAt(String(branch?.args.nodeId))).toBe(
			"Typed on this device.",
		);
		expect(callsTo(NAMES.commitEdit)).toEqual([]);
		expect(window.localStorage.length).toBe(1);

		await respond(NAMES.appendNode, {
			nodeId: branch?.args.nodeId,
			duplicate: false,
		});
		expect(window.localStorage.length).toBe(0);
		expect(second.history.hasPendingWrites).toBe(false);
		second.unmount();
	});

	it("F2: text typed after an unsent undo reopens on the node it was typed on", async () => {
		dagRows = [rootNode(), localNode()];
		const atLocal = serverAt(localNode(), LOCAL_TEXT);
		const first = mountStudio(fakeHandle());
		first.render(atLocal);
		first.run(() => first.history.undo());
		first.type("A different direction.");
		first.unmount();

		mutationCalls.length = 0;
		const reopened = fakeHandle();
		const second = mountStudio(reopened);
		second.render(atLocal);
		await settle(600);

		expect(reopened.text).toBe("A different direction.");
		expect(second.sync.draftConflict).toBeNull();
		expect(mutationCalls[0]?.name).toBe(NAMES.updatePointer);
		expect(mutationCalls[0]?.args.currentNodeId).toBe(ROOT);
		second.unmount();
	});

	it("F2: another device's autosave on the same node stays in history", async () => {
		const first = mountStudio(fakeHandle());
		first.render(AT_ROOT);
		first.type("Typed on this device.");
		first.unmount();

		mutationCalls.length = 0;
		const second = mountStudio(fakeHandle());
		second.render({
			...AT_ROOT,
			markdown: "Autosaved elsewhere.",
			updatedAt: SERVER_CLOCK_AHEAD,
			markdownHeadNodeId: ROOT,
		});
		await settle();
		expect(sentNode(callsTo(NAMES.commitEdit)[0]).parentNodeId).toBe(ROOT);
		expect(callsTo(NAMES.commitEdit)[0]?.args.markdown).toBe(
			"Autosaved elsewhere.",
		);
		expect(second.projectedMarkdown).toBe("Typed on this device.");
		expect(second.sync.draftConflict).toEqual({ kind: "restored" });
		second.unmount();

		const third = mountStudio(fakeHandle());
		third.render({
			...AT_ROOT,
			markdown: "Autosaved elsewhere.",
			updatedAt: SERVER_CLOCK_AHEAD,
		});
		await settle();
		const nodeIds = callsTo(NAMES.commitEdit)
			.filter(({ args }) => args.markdown === "Autosaved elsewhere.")
			.map((call) => sentNode(call).nodeId);
		expect(nodeIds).toHaveLength(2);
		expect(new Set(nodeIds).size).toBe(1);
		third.unmount();
	});

	it("keeps a recovered draft in storage until a confirmed node holds it", async () => {
		const first = mountStudio(fakeHandle());
		first.render(AT_ROOT);
		first.type(TYPED);
		first.unmount();
		mutationCalls.length = 0;

		const second = mountStudio(fakeHandle());
		second.render(AT_ROOT);
		await settle(0);
		await respond(NAMES.updateMarkdown, OK_SAVE);
		expect(second.syncStatus).not.toBe("saved");
		expect(loadDraft(DOC_ID)?.markdown).toBe(TYPED);

		await settle(600);
		const node = sentNode(lastCallTo(NAMES.commitEdit));
		await ackHeadCommit(node.nodeId, TYPED, 2_000, 2, [rootNode(), node]);
		expect(second.syncStatus).toBe("saved");
		expect(loadDraft(DOC_ID)).toBeNull();
		second.unmount();
	});

	it.each([
		{ after: "an unsent undo", typed: null },
		{ after: "text typed after an unsent undo", typed: "New direction." },
	])("shows another device's newer autosave instead of replacing it with $after", async ({
		typed,
	}) => {
		dagRows = [rootNode(), localNode()];
		const first = mountStudio(fakeHandle());
		first.render(serverAt(localNode(), LOCAL_TEXT));
		first.run(() => first.history.undo());
		if (typed) first.type(typed);
		first.unmount();
		mutationCalls.length = 0;

		const reopened = fakeHandle();
		const second = mountStudio(reopened);
		second.render(serverAt(localNode(), AHEAD_TEXT));
		await settle();

		expect(reopened.text).toBe(AHEAD_TEXT);
		expect(callsTo(NAMES.updatePointer)).toEqual([]);
		const branch = lastCallTo(NAMES.appendNode);
		expect(
			branch && second.history.materializeAt(String(branch.args.nodeId)),
		).toBe(typed ?? undefined);
		expect(second.sync.draftConflict).toEqual({
			kind: "in-history",
			nodeId: branch?.args.nodeId ?? ROOT,
		});
		second.unmount();
	});

	it("does not let a write from before the switch reverse an undo", async () => {
		const first = mountStudio(fakeHandle());
		first.render(AT_ROOT);
		first.type(TYPED);
		await settle(600);
		const late = sentNode(lastCallTo(NAMES.commitEdit));
		first.run(() => first.history.undo());
		first.unmount();
		mutationCalls.length = 0;

		const reopened = fakeHandle();
		const second = mountStudio(reopened);
		second.render(AT_ROOT);
		await settle();
		expect(loadDraft(DOC_ID)?.serverHeadNodeIds).toContain(late.nodeId);
		await settleSavesAhead();
		await respond(
			NAMES.updatePointer,
			{
				applied: true,
				currentNodeId: ROOT,
				updatedAt: 1_600,
				pointerRevision: 2,
			},
			{ server: { ...AT_ROOT, updatedAt: 1_600, pointerRevision: 2 } },
		);

		dagRows = [rootNode(), late];
		second.render({ ...serverAt(late, TYPED), pointerRevision: 3 });
		await settle(2_500);

		expect(reopened.text).toBe("");
		const move = lastCallTo(NAMES.updatePointer);
		expect(move?.args.currentNodeId).toBe(ROOT);
		expect(move?.args.expectedPointerRevision).toBe(3);
		second.unmount();
	});

	it("shows recovered text the server refused as kept here, not as history", async () => {
		const first = mountStudio(fakeHandle());
		first.render(AT_ROOT);
		first.type("Typed on this device.");
		first.unmount();
		mutationCalls.length = 0;

		dagRows = [rootNode(), remoteNode()];
		const second = mountStudio(fakeHandle());
		second.render(serverAt(remoteNode(), REMOTE_TEXT));
		await settle();
		const nodeId = lastCallTo(NAMES.appendNode)?.args.nodeId;
		await settleSavesAhead();
		await refuseNext(NAMES.appendNode);

		expect(second.history.hasPendingWrites).toBe(false);
		expect(second.history.nodes.map((node) => node.nodeId)).not.toContain(
			nodeId,
		);
		expect(window.localStorage.length).toBe(1);
		second.unmount();
	});

	it("saves the words Rich had not reported when the writer leaves it", async () => {
		const handle = Object.assign(fakeHandle(), { reportLastEdit: () => {} });
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		s.type("First.");
		await settle(600);
		const live = "First. Last words.";
		handle.text = live;
		handle.reportLastEdit = () => {
			handle.reportLastEdit = () => {};
			s.type(live);
		};
		s.run(() => {
			s.history.flush();
			void s.sync.flushMarkdown();
		});

		const [first] = callsTo(NAMES.commitEdit).map(sentNode);
		if (!first) throw new Error("the first sentence was not committed");
		await ackHeadCommit(first.nodeId, "First.", 2_000, 2, [rootNode(), first]);
		expect(s.syncStatus).not.toBe("saved");
		expect(loadDraft(DOC_ID)?.markdown).toBe(live);
		expect(lastCallTo(NAMES.commitEdit)?.args.markdown).toBe(live);
		s.unmount();
	});

	it("leaves a document nobody typed in alone when Rich would format it differently", async () => {
		const saved = "- one\n- two\n";
		const formatted = "* one\n\n* two\n";
		dagRows = [rootNode(saved)];
		const handle = fakeHandle();
		handle.getCanonicalMarkdown = () =>
			handle.text === saved ? formatted : handle.text;
		const s = mountStudio(handle);
		s.render({ ...AT_ROOT, markdown: saved, markdownHeadNodeId: ROOT });
		await settle();
		s.run(() => {
			s.history.flush();
			void s.sync.flushMarkdown();
		});
		await settle();

		expect(mutationCalls).toEqual([]);
		expect(s.syncStatus).toBe("saved");
		expect(loadDraft(DOC_ID)).toBeNull();
		const unload = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(unload);
		expect(unload.defaultPrevented).toBe(false);

		s.type("- one\n- two\n- three\n");
		await settle(600);
		expect(lastCallTo(NAMES.commitEdit)?.args.markdown).toBe(
			"- one\n- two\n- three\n",
		);
		s.unmount();
	});

	it("keeps an undo as it was when the writer switches mode before the server answers", async () => {
		const saved = "- one\n- two\n";
		const formatted = "* one\n\n* two\n";
		const child: HistoryNode = { ...localNode(), snapshot: LOCAL_TEXT };
		dagRows = [rootNode(saved), child];
		const handle = fakeHandle();
		handle.getCanonicalMarkdown = () =>
			handle.text === saved ? formatted : handle.text;
		const s = mountStudio(handle);
		s.render(serverAt(child, LOCAL_TEXT));
		await settle();
		mutationCalls.length = 0;
		s.run(() => s.history.undo());
		const undone = loadDraft(DOC_ID);
		s.run(() => {
			s.history.flush();
			void s.sync.flushMarkdown();
		});
		await settle();

		expect(loadDraft(DOC_ID)).toEqual(undone);
		expect(
			mutationCalls.map((call) => call.args.markdown).filter(Boolean),
		).not.toContain(formatted);
		s.unmount();
	});

	it("saves the text on screen when Rich has not reported the last words", async () => {
		const handle = Object.assign(fakeHandle(), { reportLastEdit: () => {} });
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		await settle();
		s.type("First.");
		const live = "First. Last words.";
		handle.text = live;
		handle.reportLastEdit = () => {
			handle.reportLastEdit = () => {};
			s.type(live);
		};
		s.run(() => void s.sync.flushSync());

		expect(lastCallTo(NAMES.updateMarkdown)?.args.markdown).toBe(live);
		s.unmount();
	});

	it("is saved when the server already stands where an undo wanted to go", async () => {
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(fakeHandle());
		s.render(serverAt(localNode(), LOCAL_TEXT));
		await settle();
		s.run(() => s.history.undo());
		await settleSavesAhead();
		await respond(
			NAMES.updatePointer,
			{ applied: false, currentNodeId: ROOT, pointerRevision: 3 },
			{
				server: {
					...AT_ROOT,
					updatedAt: SERVER_CLOCK_AHEAD + 1,
					pointerRevision: 3,
					markdownHeadNodeId: ROOT,
				},
			},
		);
		await settle();

		expect(s.syncStatus).toBe("saved");
		expect(loadDraft(DOC_ID)).toBeNull();
		s.type("Next words.");
		await settle(600);
		expect(lastCallTo(NAMES.commitEdit)?.args.expectedHeadNodeId).toBe(ROOT);
		s.unmount();
	});

	it.each([
		["refused", { applied: false }],
		["applied", { applied: true, updatedAt: SERVER_CLOCK_AHEAD + 1 }],
	])("shows another device's newer text that arrives before an undo is answered as %s", async (_name, answer) => {
		dagRows = [rootNode(), localNode()];
		const handle = fakeHandle();
		const s = mountStudio(handle);
		s.render(serverAt(localNode(), LOCAL_TEXT));
		await settle();
		s.run(() => s.history.undo());
		await settleSavesAhead();

		const atRoot = {
			...AT_ROOT,
			updatedAt: SERVER_CLOCK_AHEAD + 1,
			pointerRevision: 3,
			markdownHeadNodeId: ROOT,
		};
		s.render(atRoot);
		dagRows = [rootNode(), localNode(), remoteNode()];
		s.render({
			...serverAt(remoteNode(), REMOTE_TEXT),
			updatedAt: SERVER_CLOCK_AHEAD + 2,
			pointerRevision: 4,
		});
		await respond(NAMES.updatePointer, {
			...answer,
			currentNodeId: ROOT,
			pointerRevision: 3,
		});
		await settle();

		expect(handle.text).toBe(REMOTE_TEXT);
		expect(s.history.currentNodeId).toBe(remoteNode().nodeId);
		expect(s.syncStatus).toBe("saved");
		s.unmount();
	});

	it("shows another device's autosave on the node an unanswered undo went to", async () => {
		dagRows = [rootNode(), localNode()];
		const handle = fakeHandle();
		const s = mountStudio(handle);
		s.render(serverAt(localNode(), LOCAL_TEXT));
		await settle();
		s.run(() => s.history.undo());
		await settleSavesAhead();

		s.render({
			...AT_ROOT,
			markdown: "Autosaved on the other device.",
			updatedAt: SERVER_CLOCK_AHEAD + 1,
			pointerRevision: 3,
			markdownHeadNodeId: ROOT,
		});
		await respond(NAMES.updatePointer, {
			applied: false,
			currentNodeId: ROOT,
			pointerRevision: 3,
		});
		await settle();

		expect(handle.text).toBe("Autosaved on the other device.");
		s.unmount();
	});

	it("keeps another device's later move to a node this device once queued", async () => {
		const child = localNode();
		const grandchild: HistoryNode = {
			...remoteNode(),
			parentNodeId: child.nodeId,
			createdAt: 3,
		};
		dagRows = [rootNode(), child, grandchild];
		const first = mountStudio(fakeHandle());
		first.render(serverAt(grandchild, REMOTE_TEXT));
		first.run(() => first.history.undo());
		first.run(() => first.history.undo());
		expect(loadDraft(DOC_ID)?.serverHeadNodeIds).toContain(child.nodeId);
		first.unmount();
		mutationCalls.length = 0;

		const second = mountStudio(fakeHandle());
		second.render(serverAt(grandchild, REMOTE_TEXT));
		await settle();
		await settleSavesAhead();
		const atRoot = {
			...AT_ROOT,
			updatedAt: SERVER_CLOCK_AHEAD + 1,
			pointerRevision: 3,
			markdownHeadNodeId: ROOT,
		};
		await respond(
			NAMES.updatePointer,
			{
				applied: true,
				currentNodeId: ROOT,
				updatedAt: atRoot.updatedAt,
				pointerRevision: 3,
			},
			{ server: atRoot },
		);
		await settle();
		mutationCalls.length = 0;

		second.type("New from the start.");
		await settle(600);
		await settleSavesAhead();
		await respond(NAMES.commitEdit, {
			committed: false,
			diverged: true,
			remoteHeadNodeId: child.nodeId,
			remotePointerRevision: 4,
		});

		expect(callsTo(NAMES.updatePointer)).toEqual([]);
		second.unmount();
	});

	it("records text typed straight after an undo", async () => {
		dagRows = [rootNode(), localNode()];
		const s = mountStudio(fakeHandle());
		s.render(serverAt(localNode(), LOCAL_TEXT));
		s.run(() => s.history.undo());
		s.type("New direction.");
		s.run(() => s.history.flush());
		expect(s.history.materializeAt(s.history.currentNodeId ?? "")).toBe(
			"New direction.",
		);
		s.unmount();
	});

	it("takes back only the paste when undo follows it at once", () => {
		const handle = fakeHandle();
		const s = mountStudio(handle);
		s.render(AT_ROOT);
		s.run(() => {
			handle.text = "Typed.";
			s.history.recordChange();
			handle.text = "Typed. Pasted.";
			s.history.recordChange({ structural: true });
			s.history.undo();
		});
		expect(handle.text).toBe("Typed.");
		s.unmount();
	});

	it("clears a recovered draft that storage had no room to update", async () => {
		saveDraft(DOC_ID, "Draft", "stored-before", {
			kind: "draft",
			baseNodeIds: [ROOT],
			serverHeadNodeIds: [ROOT],
		});
		window.localStorage.setItem = () => {
			throw new DOMException("full", "QuotaExceededError");
		};
		const s = mountStudio(fakeHandle());
		s.render(AT_ROOT);
		await settle(0);
		s.type("Draft two.");
		await settle(600);
		await settleSavesAhead();
		const commit = lastCallTo(NAMES.commitEdit);
		expect(commit?.args.markdown).toBe("Draft two.");
		const node = sentNode(commit);
		await ackHeadCommit(node.nodeId, "Draft two.", 2_000, 2, [
			rootNode(),
			node,
		]);
		await settle();
		expect(s.syncStatus).toBe("saved");
		expect(window.localStorage.length).toBe(0);
		s.unmount();
	});

	it("still sends every queued edit after a switch when storage is full", async () => {
		const s = mountStudio(fakeHandle());
		s.render(AT_ROOT);
		window.localStorage.setItem = () => {
			throw new DOMException("full", "QuotaExceededError");
		};
		for (const text of ["First sentence.", "First sentence. Second."]) {
			s.type(text);
			await settle(600);
		}
		s.type(FULL);
		s.unmount();

		let revision = 1;
		for (let sent = 0; sent < 3; sent += 1) {
			await settleSavesAhead();
			const node = sentNode(lastCallTo(NAMES.commitEdit));
			revision += 1;
			await respond(NAMES.commitEdit, {
				committed: true,
				headNodeId: node.nodeId,
				updatedAt: 1_000 + revision,
				pointerRevision: revision,
			});
		}
		expect(callsTo(NAMES.commitEdit).map(({ args }) => args.markdown)).toEqual([
			"First sentence.",
			"First sentence. Second.",
			FULL,
		]);
	});

	it("F2: an edit that closes the previous one leaves the newest text in storage", async () => {
		const s = mountStudio(fakeHandle());
		s.render(AT_ROOT);
		s.type("A long opening line.");
		s.type("X A long opening line.");
		expect(callsTo(NAMES.commitEdit)).toHaveLength(1);
		expect(loadDraft(DOC_ID)?.markdown).toBe("X A long opening line.");
		s.unmount();
	});

	it("F10: a full disk stops neither the save, the history, nor the close warning", async () => {
		const s = mountStudio(fakeHandle());
		s.render(AT_ROOT);
		window.localStorage.setItem = () => {
			throw new DOMException("full", "QuotaExceededError");
		};
		s.type(TYPED);
		await settle(600);

		expect(s.syncStatus).not.toBe("saved");
		const closing = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(closing);
		expect(closing.defaultPrevented).toBe(true);

		await settleSavesAhead();
		const commit = lastCallTo(NAMES.commitEdit);
		expect(commit?.args.markdown).toBe(TYPED);
		const node = sentNode(commit);
		await ackHeadCommit(node.nodeId, TYPED, 2_000, 2, [rootNode(), node]);
		await settle();
		expect(s.syncStatus).toBe("saved");
		s.unmount();
	});

	it("leaves the draft alone while the document is not this account's to read", async () => {
		const first = mountStudio(fakeHandle());
		first.render(AT_ROOT);
		first.type("Private words.");
		first.unmount();

		const other = fakeHandle();
		const second = mountStudio(other);
		second.render(undefined);
		await settle();
		expect(second.projectedMarkdown).toBeNull();
		expect(other.seeds).toEqual([]);
		expect(loadDraft(DOC_ID)?.markdown).toBe("Private words.");
		second.unmount();
	});

	it("redoes a transform whose own instruction starts with review:", async () => {
		dagRows = [
			rootNode(),
			{ ...localNode(), origin: "ai:review: make it shorter" },
		];
		const s = mountStudio(fakeHandle());
		s.render(AT_ROOT);
		s.run(() => s.history.redo());
		expect(s.history.currentNodeId).toBe(LOCAL_NODE);
		s.unmount();
	});

	it("SEC-1: redo returns to the owner's edit, never into a suggestion", async () => {
		const suggestion = (nodeId: string, origin: string): HistoryNode => ({
			...remoteNode(),
			nodeId,
			origin,
			createdAt: SERVER_CLOCK_AHEAD,
		});
		dagRows = [
			rootNode(),
			localNode(),
			suggestion("reviewer", "review:someone"),
			suggestion("ai-review", "ai:review:some-model"),
			{ ...suggestion("reply", "review:someone"), parentNodeId: LOCAL_NODE },
		];
		const handle = fakeHandle();
		const s = mountStudio(handle);
		s.render(serverAt(localNode(), LOCAL_TEXT));
		expect(s.history.canRedo).toBe(false);
		s.run(() => s.history.redo());
		expect(s.history.currentNodeId).toBe(LOCAL_NODE);

		s.run(() => s.history.undo());
		expect(s.history.canRedo).toBe(true);
		s.run(() => s.history.redo());
		expect(s.history.currentNodeId).toBe(LOCAL_NODE);
		expect(handle.text).toBe(LOCAL_TEXT);
		s.unmount();
	});

	it("redo returns to the writer's own step, not to a later draft that the server kept", async () => {
		const kept = {
			...remoteNode(),
			origin: "server",
			createdAt: SERVER_CLOCK_AHEAD,
		};
		dagRows = [rootNode(), localNode(), kept];
		const s = mountStudio(fakeHandle());
		s.render(serverAt(localNode(), LOCAL_TEXT));
		s.run(() => s.history.undo());
		expect(s.history.currentNodeId).toBe(ROOT);
		s.run(() => s.history.redo());
		expect(s.history.currentNodeId).toBe(LOCAL_NODE);

		s.run(() => s.history.navigateTo(REMOTE));
		expect(s.history.currentNodeId).toBe(REMOTE);
		s.unmount();
	});

	it("redo returns to the newest step, not to an older one that reached the server later", async () => {
		dagRows = [
			rootNode(),
			localNode(),
			{ ...remoteNode(), createdAt: (localNode().createdAt ?? 0) - 1 },
		];
		const s = mountStudio(fakeHandle());
		s.render(serverAt(localNode(), LOCAL_TEXT));
		s.run(() => s.history.undo());
		expect(s.history.currentNodeId).toBe(ROOT);
		s.run(() => s.history.redo());
		expect(s.history.currentNodeId).toBe(LOCAL_NODE);
		s.unmount();
	});

	it("redoes the owner's edit that was written on a suggestion", async () => {
		dagRows = [
			rootNode(),
			{ ...remoteNode(), origin: "review:someone" },
			{ ...localNode(), parentNodeId: REMOTE },
		];
		const s = mountStudio(fakeHandle());
		s.render(serverAt(localNode(), LOCAL_TEXT));
		s.run(() => s.history.undo());
		expect(s.history.currentNodeId).toBe(ROOT);
		expect(s.history.canRedo).toBe(true);
		s.run(() => s.history.redo());
		expect(s.history.currentNodeId).toBe(LOCAL_NODE);
		s.unmount();
	});

	it("SEC-1: neither a choice in History nor undo opens a suggestion", async () => {
		const suggestion: HistoryNode = {
			...remoteNode(),
			origin: "review:someone",
		};
		dagRows = [
			rootNode(),
			suggestion,
			{ ...localNode(), parentNodeId: REMOTE },
		];
		const handle = fakeHandle();
		const s = mountStudio(handle);
		s.render(serverAt(localNode(), LOCAL_TEXT));

		s.run(() => s.history.navigateTo(REMOTE));
		expect(s.history.currentNodeId).toBe(LOCAL_NODE);
		expect(callsTo(NAMES.updatePointer)).toHaveLength(0);

		s.run(() => s.history.undo());
		expect(s.history.currentNodeId).toBe(ROOT);
		expect(s.history.canUndo).toBe(false);
		s.unmount();
	});
});

describe("typing in a source editor (ADR-46)", () => {
	const SAVED = "Saved text.\n";
	const KEYS = " and some more words typed at a steady pace";

	beforeEach(() => {
		(
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT = true;
		mutationCalls.length = 0;
		dagRows = [rootNode(SAVED)];
		renderServer = null;
		installLocalStorage();
		vi.useFakeTimers();
	});

	async function open() {
		const handle = sourceHandle();
		const s = mountStudio(handle);
		s.render({ ...AT_ROOT, markdown: SAVED, markdownHeadNodeId: ROOT });
		await settle();
		mutationCalls.length = 0;
		handle.serialized = 0;
		return { handle, s };
	}

	function closeGroup() {
		act(() => {
			vi.advanceTimersByTime(500);
		});
		expect(mutationCalls).toEqual([]);
	}

	it("serializes once per pause, not per key, and uploads the text once", async () => {
		const { handle, s } = await open();
		for (let end = 1; end <= KEYS.length; end++) {
			s.type(`Saved text.${KEYS.slice(0, end)}`);
			await settle(80);
		}
		expect(handle.serialized).toBe(0);

		await settle();
		expect(handle.serialized).toBe(1);
		expect(mutationCalls.map((call) => call.name)).toEqual([NAMES.commitEdit]);
		const text = `Saved text.${KEYS}\n`;
		expect(mutationCalls[0]?.args).toMatchObject({
			markdown: text,
			title: `Saved text.${KEYS}`,
			wordCount: 11,
		});
		expect(s.sync.wordCount).toBe(11);
		expect(s.syncStatus).toBe("unsynced");

		const node = mutationCalls[0]?.args.node as HistoryNode;
		await ackHeadCommit(node.nodeId, text, 2_000, 2, [rootNode(SAVED), node]);
		await settle();
		expect(s.syncStatus).toBe("saved");
		expect(mutationCalls).toHaveLength(1);
		s.unmount();
	});

	it("keeps the newest words in storage on every key, past a commit of older ones", async () => {
		const { s } = await open();
		for (let end = 1; end <= 80; end++) {
			const typed = `Saved text. ${"x".repeat(end)}`;
			s.type(typed);
			expect(loadDraft(DOC_ID)?.markdown).toBe(typed);
			await settle(100);
			expect(loadDraft(DOC_ID)?.markdown).toBe(typed);
			expect(s.syncStatus).toBe("unsynced");
		}
		expect(callsTo(NAMES.commitEdit)).toHaveLength(1);
		s.unmount();
	});

	it.each<[string, (history: HistoryController) => void]>([
		["undo", (history) => history.undo()],
		["a version tag", (history) => void history.tagVersion("v1")],
		["an AI accept", (history) => void history.commitProgrammatic(AI)],
	])("%s commits text that is still waiting to be serialized", async (_name, leave) => {
		const { s } = await open();
		s.type("Saved text. Typed");
		closeGroup();
		s.run(() => leave(s.history));
		expect(callsTo(NAMES.commitEdit)[0]?.args.markdown).toBe(
			"Saved text. Typed\n",
		);
		s.unmount();
	});

	it("closing the document sends text that is still waiting to be serialized", async () => {
		const { s } = await open();
		s.type("Saved text. Typed");
		closeGroup();
		s.unmount();
		expect(mutationCalls.map((call) => call.name)).toEqual([
			NAMES.updateMarkdown,
		]);
		expect(mutationCalls[0]?.args.markdown).toBe("Saved text. Typed\n");
	});

	it("reopens a crash copy as canonical text", async () => {
		const { s } = await open();
		s.type("Saved text.\n*  Typed");
		s.unmount();

		const { handle, s: reopened } = await open();
		expect(handle.text).toBe("Saved text.\n\n- Typed\n");
		expect(loadDraft(DOC_ID)?.markdown).toBe("Saved text.\n\n- Typed\n");
		reopened.unmount();
	});

	it("keeps the crash copy canonical when the text was read before a repeated change", async () => {
		const { handle, s } = await open();
		s.type("Saved text.\n*  Typed");
		handle.getCanonicalMarkdown();
		act(() => s.sync.handleEditorChange());
		s.unmount();

		const { handle: next, s: reopened } = await open();
		expect(next.text).toBe("Saved text.\n\n- Typed\n");
		reopened.unmount();
	});

	it("returns to saved when an edit changes nothing in the saved text", async () => {
		const { s } = await open();
		s.type("Saved text.  ");
		expect(s.syncStatus).toBe("unsynced");
		await settle();
		expect(s.syncStatus).toBe("saved");
		expect(loadDraft(DOC_ID)).toBeNull();
		expect(mutationCalls).toEqual([]);
		s.unmount();
	});
});

describe("two windows were both typed in", () => {
	const FIRST = "The first paragraph.";
	const LAST = "The last paragraph.";
	const BASE = `${FIRST}\n\n${LAST}\n`;
	const THEIRS = "01THEIRSNODE000000000000A";
	const THEIRS_NEXT = "01THEIRSNODE000000000000B";
	const CHANGED = "The first words, by the other window.";
	const THEIR_TEXT = `${CHANGED}\n\n${LAST}\n`;
	const JOINED = "Joined your text with changes from another window or device.";
	const KEPT =
		"Kept your text where another window or device changed the same place. The other text is in History.";
	const ADOPTED = "Updated from another window or device.";
	const REPLACED = " Your replaced words are in History.";

	let toasts: string[] = [];
	const onToast = (event: Event) => {
		toasts.push((event as CustomEvent<{ message: string }>).detail.message);
	};

	beforeEach(() => {
		(
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT = true;
		mutationCalls.length = 0;
		renderServer = null;
		installLocalStorage();
		vi.useFakeTimers();
		toasts = [];
		window.addEventListener("recto:toast", onToast);
		return () => window.removeEventListener("recto:toast", onToast);
	});

	function node(
		nodeId: string,
		parentNodeId: string,
		markdown: string,
	): HistoryNode {
		return {
			nodeId,
			parentNodeId,
			patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
			snapshot: markdown,
			selection: null,
			origin: "other-device",
			createdAt: 5,
		};
	}

	function serverAt(
		nodeId: string,
		markdown: string,
		pointerRevision: number,
	): ServerDoc {
		return {
			currentNodeId: nodeId,
			markdown,
			updatedAt: 1_000 * pointerRevision,
			pointerRevision,
			markdownHeadNodeId: nodeId,
		};
	}

	function open(base = BASE, handle = fakeHandle()) {
		dagRows = [rootNode(base)];
		const s = mountStudio(handle);
		s.render(serverAt(ROOT, base, 1));
		return { s, handle };
	}

	/** The join waits for a quiet editor, and its commit for the end of a group. */
	async function untilJoined(): Promise<void> {
		await settle();
		await settle(600);
	}

	function commits(): Array<Record<string, unknown>> {
		return callsTo(NAMES.commitEdit).map((call) => call.args);
	}

	function textsAfter(history: HistoryController, count: number) {
		return history.nodes
			.slice(count)
			.map(({ nodeId }) => history.materializeAt(nodeId));
	}

	function sentNode(index: number): HistoryNode {
		return commits()[index]?.node as HistoryNode;
	}

	/** The server keeps `theirs` as the head and stores the refused node beside it. */
	async function refuseCommit(
		theirs: HistoryNode,
		pointerRevision = 2,
		server = serverAt(theirs.nodeId, theirs.snapshot ?? "", pointerRevision),
	): Promise<void> {
		await settleSavesAhead();
		const call = outstanding()[0];
		await respond(
			NAMES.commitEdit,
			{
				committed: false,
				diverged: true,
				remoteHeadNodeId: theirs.nodeId,
				remotePointerRevision: pointerRevision,
			},
			{
				server,
				dag: [
					...(dagRows ?? []).filter((row) => row.nodeId !== theirs.nodeId),
					theirs,
					call?.args.node as HistoryNode,
				],
			},
		);
	}

	/** Accepts every write that waits, and returns the stored nodes. */
	async function acceptAll(): Promise<HistoryNode[]> {
		while (outstanding().length > 0) {
			await settleSavesAhead();
			const call = outstanding()[0];
			if (!call) break;
			const revision = 5 + mutationCalls.indexOf(call);
			if (call.name === NAMES.createVersion) {
				await respond(NAMES.createVersion, "version");
				continue;
			}
			const markdown = String(call.args.markdown);
			if (call.name === NAMES.updatePointer) {
				const nodeId = String(call.args.currentNodeId);
				await respond(
					NAMES.updatePointer,
					{
						applied: true,
						currentNodeId: nodeId,
						pointerRevision: revision,
						updatedAt: 1_000 * revision,
					},
					{ server: serverAt(nodeId, markdown, revision) },
				);
				continue;
			}
			const sent = call.args.node as HistoryNode;
			await ackHeadCommit(sent.nodeId, markdown, 1_000 * revision, revision, [
				...(dagRows ?? []),
				sent,
			]);
		}
		return dagRows ?? [];
	}

	it("keeps the words of the window whose commit was refused, on top of the other window's head", async () => {
		const { s, handle } = open();
		const mine = `${FIRST}\n\n${LAST} Mine.\n`;
		s.type(mine);
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT));
		expect(handle.text).toBe(mine);

		await settle(1_500);
		const merged = `${CHANGED}\n\n${LAST} Mine.\n`;
		expect(handle.text).toBe(merged);
		expect(s.projectedMarkdown).toBe(merged);
		expect(toasts).toEqual([JOINED]);
		expect(s.history.materializeAt(THEIRS)).toBe(THEIR_TEXT);
		expect(loadDraft(DOC_ID)?.markdown).toBe(merged);
		expect(s.syncStatus).toBe("unsynced");

		await settle(600);
		expect(commits()).toHaveLength(2);
		expect(commits()[1]).toMatchObject({
			markdown: merged,
			expectedHeadNodeId: THEIRS,
		});
		const saved = sentNode(1).nodeId;
		await ackHeadCommit(saved, merged, 3_000, 3, [
			...(dagRows ?? []),
			sentNode(1),
		]);
		await settle();
		expect(handle.text).toBe(merged);
		expect(s.syncStatus).toBe("saved");
		expect(loadDraft(DOC_ID)).toBeNull();
		s.unmount();
	});

	it("puts the other window's words first when both added text at the end", async () => {
		const { s, handle } = open("Start\n");
		s.type("Start mine\n");
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, "Start theirs\n"));
		await untilJoined();

		expect(handle.text).toBe("Start theirs mine\n");
		expect(toasts).toEqual([JOINED]);
		s.unmount();
	});

	it("keeps both texts when each window started an empty document", async () => {
		const { s, handle } = open("");
		s.type("morning light\n");
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, "Start\n"));
		await untilJoined();

		expect(handle.text).toBe("Start\n\nmorning light\n");
		s.unmount();
	});

	it("keeps every refused commit, not only the last one", async () => {
		const { s, handle } = open();
		const one = `${FIRST}\n\n${LAST} One.\n`;
		const two = `${FIRST} Two.\n\n${LAST} One.\n`;
		s.type(one);
		await settle(600);
		s.type(two);
		await settle(600);
		const theirs = node(THEIRS, ROOT, `Theirs.\n\n${BASE}`);
		await refuseCommit(theirs);
		await refuseCommit(theirs);
		await untilJoined();

		expect(handle.text).toBe(`Theirs.\n\n${two}`);
		expect(commits().at(-1)).toMatchObject({
			markdown: `Theirs.\n\n${two}`,
			expectedHeadNodeId: THEIRS,
		});
		s.unmount();
	});

	it("keeps typing on screen while the head moves twice, then joins the newest head", async () => {
		const { s, handle } = open();
		s.type(`${FIRST}\n\n${LAST} One\n`);
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT));
		await settle(1_000);
		s.type(`${FIRST}\n\n${LAST} One two\n`);
		await settle(600);
		const next = node(THEIRS_NEXT, THEIRS, `${THEIR_TEXT}\nTheir ending.\n`);
		await refuseCommit(next, 3);
		await settle(1_000);
		s.type(`${FIRST}\n\n${LAST} One two three\n`);
		await settle(600);
		expect(handle.text).toBe(`${FIRST}\n\n${LAST} One two three\n`);
		await refuseCommit(next, 3);
		await untilJoined();

		const merged = `${CHANGED}\n\n${LAST} One two three\n\nTheir ending.\n`;
		expect(handle.text).toBe(merged);
		expect(commits().at(-1)).toMatchObject({
			markdown: merged,
			expectedHeadNodeId: THEIRS_NEXT,
		});
		s.unmount();
	});

	it("keeps the words when the other window undid the node they were typed on", async () => {
		const { s, handle } = open("Start\n");
		s.type("Start one\n");
		await settle(600);
		await ackHeadCommit(sentNode(0).nodeId, "Start one\n", 2_000, 2, [
			rootNode("Start\n"),
			sentNode(0),
		]);
		s.type("Start one two\n");
		await settle(600);
		await refuseCommit(rootNode("Start\n"), 3);
		await untilJoined();

		expect(s.history.currentNodeId).not.toBe(ROOT);
		expect(handle.text).toBe("Start one two\n");
		expect(commits().at(-1)).toMatchObject({
			markdown: "Start one two\n",
			expectedHeadNodeId: ROOT,
		});
		s.unmount();
	});

	it("says that the other text is in History when both changed the same words", async () => {
		const { s, handle } = open();
		const mine = `The first section.\n\n${LAST}\n`;
		s.type(mine);
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT));
		await untilJoined();

		expect(handle.text).toBe(mine);
		expect(toasts).toEqual([KEPT]);
		expect(commits().at(-1)).toMatchObject({
			markdown: mine,
			expectedHeadNodeId: THEIRS,
		});
		expect(s.history.materializeAt(THEIRS)).toBe(THEIR_TEXT);
		s.unmount();
	});

	it("shows the other window's text when it already holds every word typed here", async () => {
		const { s, handle } = open("Start\n");
		s.type("Start one\n");
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, "Start one two\n"));
		await untilJoined();

		expect(handle.text).toBe("Start one two\n");
		expect(s.history.currentNodeId).toBe(THEIRS);
		expect(commits()).toHaveLength(1);
		expect(s.syncStatus).toBe("saved");
		expect(toasts).toEqual([ADOPTED]);
		s.unmount();
	});

	it("adopts the other window's head after a refused undo with no typing after it", async () => {
		const { s, handle } = open();
		s.type(`${FIRST}\n\n${LAST} Mine.\n`);
		await settle(600);
		const theirs = node(THEIRS, ROOT, THEIR_TEXT);
		s.run(() => s.history.undo());
		await refuseCommit(theirs);
		await respond(NAMES.updatePointer, {
			applied: false,
			currentNodeId: THEIRS,
			pointerRevision: 2,
		});
		await untilJoined();

		expect(handle.text).toBe(THEIR_TEXT);
		expect(s.history.currentNodeId).toBe(THEIRS);
		expect(commits()).toHaveLength(1);
		expect(toasts).toEqual([ADOPTED]);
		s.unmount();
	});

	describe("after an edit that was taken back at once", () => {
		const theirs = node(THEIRS, ROOT, THEIR_TEXT);
		const moved = {
			applied: false,
			currentNodeId: THEIRS,
			pointerRevision: 3,
		};

		/** Types a letter and removes it before it becomes a node. */
		function typeAndTakeBack(s: ReturnType<typeof mountStudio>, text: string) {
			s.type(`${text}x`);
			s.type(text);
		}
		function moveHead(
			s: ReturnType<typeof mountStudio>,
			head = theirs,
			revision = 2,
		) {
			dagRows = [...(dagRows ?? []), head];
			s.render(serverAt(head.nodeId, head.snapshot ?? "", revision));
		}
		async function typeAndSave(s: ReturnType<typeof mountStudio>) {
			s.type(`${FIRST}\n\n${LAST} Mine.\n`);
			await settle(600);
			await acceptAll();
		}

		it("shows the other window's text", async () => {
			const { s, handle } = open();
			await settle();
			typeAndTakeBack(s, BASE);
			moveHead(s);
			await untilJoined();
			expect(handle.text).toBe(THEIR_TEXT);
			expect(s.history.currentNodeId).toBe(THEIRS);
			expect(s.syncStatus).toBe("saved");
			expect(loadDraft(DOC_ID)).toBeNull();
			expect(commits()).toEqual([]);
			expect(toasts).toEqual([ADOPTED]);

			s.type(`${THEIR_TEXT}More.\n`);
			await settle(600);
			expect(sentNode(0).parentNodeId).toBe(THEIRS);
			s.unmount();
		});

		it("loses nothing when the page reloads first", async () => {
			const { s } = open();
			await settle();
			typeAndTakeBack(s, BASE);
			moveHead(s);
			s.unmount();
			const reopened = fakeHandle();
			const second = mountStudio(reopened);
			second.render(serverAt(THEIRS, THEIR_TEXT, 2));
			await untilJoined();
			expect(reopened.text).toBe(THEIR_TEXT);
			expect(second.syncStatus).toBe("saved");
			expect(second.sync.draftConflict).toBeNull();
			second.unmount();
		});

		it.each([
			["an undo", (s: ReturnType<typeof mountStudio>) => s.history.undo()],
			[
				"a restore",
				(s: ReturnType<typeof mountStudio>) => s.history.restoreVersion(ROOT),
			],
		])("shows the other window's text when it also refused %s", async (name, step) => {
			const { s, handle } = open();
			await typeAndSave(s);
			s.run(() => step(s));
			typeAndTakeBack(s, BASE);
			await settle(100);
			const late = node(THEIRS, sentNode(0).nodeId, THEIR_TEXT);
			if (name === "an undo") {
				await respond(NAMES.updatePointer, moved, {
					server: serverAt(THEIRS, THEIR_TEXT, 9),
					dag: [...(dagRows ?? []), late],
				});
			} else {
				await refuseCommit(late, 9);
			}
			await untilJoined();
			await untilJoined();
			expect(handle.text).toBe(THEIR_TEXT);
			expect(s.syncStatus).toBe("saved");
			expect(loadDraft(DOC_ID)).toBeNull();
			s.unmount();
		});

		it("shows the other window's text when a refused undo is answered after an autosave went out", async () => {
			const { s, handle } = open();
			await typeAndSave(s);
			s.run(() => s.history.undo());
			typeAndTakeBack(s, BASE);
			await settle(600);
			await respond(NAMES.updatePointer, moved, {
				server: serverAt(THEIRS, THEIR_TEXT, 9),
				dag: [...(dagRows ?? []), node(THEIRS, sentNode(0).nodeId, THEIR_TEXT)],
			});
			await respond(NAMES.updateMarkdown, {
				updatedAt: 9_000,
				stale: true,
				headMoved: true,
			});
			await untilJoined();
			await untilJoined();
			expect(handle.text).toBe(THEIR_TEXT);
			expect(s.syncStatus).toBe("saved");
			expect(loadDraft(DOC_ID)).toBeNull();
			s.unmount();
		});

		/** Saves a letter, and leaves the save that removes it unanswered. */
		async function sendARemovedLetter(s: ReturnType<typeof mountStudio>) {
			await settle();
			s.type(`${BASE}x`);
			s.run(() => void s.sync.flushMarkdown());
			await respond(NAMES.updateMarkdown, OK_SAVE, {
				server: { ...serverAt(ROOT, `${BASE}x`, 1), updatedAt: 1_500 },
			});
			s.type(BASE);
			await settle(550);
			expect(outstanding()[0]).toMatchObject({
				name: NAMES.updateMarkdown,
				args: { markdown: BASE },
			});
		}
		async function answerHeadMoved() {
			await respond(
				NAMES.updateMarkdown,
				{ updatedAt: 2_000, stale: true, headMoved: true },
				{
					server: serverAt(THEIRS, THEIR_TEXT, 2),
					dag: [...(dagRows ?? []), theirs],
				},
			);
		}

		it("shows the other window's text when the save that removes a letter meets a moved head", async () => {
			const { s, handle } = open();
			await sendARemovedLetter(s);
			await answerHeadMoved();
			await untilJoined();
			expect(handle.text).toBe(THEIR_TEXT);
			expect(s.history.currentNodeId).toBe(THEIRS);
			expect(s.syncStatus).toBe("saved");
			expect(loadDraft(DOC_ID)).toBeNull();
			expect(commits()).toEqual([]);
			s.unmount();
		});

		it("keeps words typed before the save that removes a letter meets a moved head", async () => {
			const mine = `${FIRST}\n\n${LAST} Mine.\n`;
			const { s, handle } = open();
			await sendARemovedLetter(s);
			s.type(mine);
			await answerHeadMoved();
			expect(loadDraft(DOC_ID)?.markdown).toBe(mine);
			expect(s.syncStatus).toBe("unsynced");
			await settle(600);
			await refuseCommit(theirs);
			await untilJoined();
			await acceptAll();
			await settle();
			expect(handle.text).toBe(`${CHANGED}\n\n${LAST} Mine.\n`);
			expect(s.syncStatus).toBe("saved");
			s.unmount();
		});

		it("keeps the copy in storage until the server answers the undo before it", async () => {
			const { s } = open();
			await settle();
			s.type(`${FIRST}\n\n${LAST} Mine.\n`);
			await settle(600);
			s.run(() => s.history.undo());
			typeAndTakeBack(s, BASE);
			await settle();
			expect(loadDraft(DOC_ID)?.markdown).toBe(BASE);
			expect(s.syncStatus).toBe("unsynced");

			await acceptAll();
			await settle();
			expect(callsTo(NAMES.updatePointer)).toHaveLength(1);
			expect(loadDraft(DOC_ID)).toBeNull();
			expect(s.syncStatus).toBe("saved");
			s.unmount();
		});

		it("does not replace the text before the server answers an undo", async () => {
			const { s, handle } = open();
			await typeAndSave(s);
			s.run(() => s.history.undo());
			typeAndTakeBack(s, BASE);
			moveHead(s, theirs, 9);
			await untilJoined();
			expect(outstanding()[0]?.name).toBe(NAMES.updatePointer);
			expect(handle.text).toBe(BASE);
			expect(loadDraft(DOC_ID)).not.toBeNull();
			s.unmount();
		});

		it("still joins words that stay", async () => {
			const { s, handle } = open();
			await settle();
			typeAndTakeBack(s, BASE);
			moveHead(s);
			s.type(`${FIRST}\n\n${LAST} Mine.\n`);
			await settle(600);
			await refuseCommit(theirs);
			await untilJoined();
			expect(handle.text).toBe(`${CHANGED}\n\n${LAST} Mine.\n`);
			s.unmount();
		});

		it("is saved, and follows, when a change leaves text that another window saved ahead", async () => {
			const { s, handle } = open("Start.\n");
			s.render({ ...serverAt(ROOT, "Start. Ahead.\n", 1), updatedAt: 2_000 });
			await untilJoined();
			s.type("Start. Ahead.\n");
			await untilJoined();
			expect(commits()).toEqual([]);
			expect(s.syncStatus).toBe("saved");

			s.type("Start. Ahead.\n");
			moveHead(s);
			await untilJoined();
			expect(handle.text).toBe(THEIR_TEXT);
			expect(s.syncStatus).toBe("saved");
			s.unmount();
		});
	});

	it("stays saved when a refused autosave is answered after the other text is shown", async () => {
		const { s, handle } = open();
		s.type(`${FIRST}\n\n${LAST} Mine.\n`);
		await settle(600);
		await acceptAll();
		s.run(() => s.history.undo());
		await act(async () => {
			void s.sync.flushMarkdown();
		});
		expect(outstanding().map(({ name }) => name)).toEqual([
			NAMES.updatePointer,
			NAMES.updateMarkdown,
		]);
		await settle();
		await respond(
			NAMES.updatePointer,
			{ applied: false, currentNodeId: THEIRS, pointerRevision: 9 },
			{
				server: serverAt(THEIRS, THEIR_TEXT, 9),
				dag: [...(dagRows ?? []), node(THEIRS, sentNode(0).nodeId, THEIR_TEXT)],
			},
		);
		expect(handle.text).toBe(THEIR_TEXT);
		await respond(NAMES.updateMarkdown, {
			updatedAt: 9_000,
			stale: true,
			headMoved: true,
		});
		await untilJoined();
		expect(s.syncStatus).toBe("saved");
		s.unmount();
	});

	it("keeps text typed after a refused undo", async () => {
		const { s, handle } = open();
		const one = `${FIRST}\n\n${LAST} One.\n`;
		s.type(one);
		await settle(600);
		await ackHeadCommit(sentNode(0).nodeId, one, 2_000, 2, [
			rootNode(BASE),
			sentNode(0),
		]);
		s.run(() => s.history.undo());
		s.type(`${FIRST} Typed.\n\n${LAST}\n`);
		await settle(600);
		const theirs = node(THEIRS, sentNode(0).nodeId, `Theirs.\n\n${one}`);
		await settleSavesAhead();
		await respond(
			NAMES.updatePointer,
			{ applied: false, currentNodeId: THEIRS, pointerRevision: 3 },
			{
				server: serverAt(THEIRS, theirs.snapshot ?? "", 3),
				dag: [...(dagRows ?? []), theirs],
			},
		);
		await refuseCommit(theirs, 3);
		await untilJoined();

		expect(handle.text).toBe(`Theirs.\n\n${FIRST} Typed.\n\n${LAST}\n`);
		s.unmount();
	});

	it("adopts the other window's head after a refused version restore", async () => {
		const { s, handle } = open();
		s.type(`${FIRST}\n\n${LAST} One.\n`);
		await settle(600);
		await ackHeadCommit(
			sentNode(0).nodeId,
			`${FIRST}\n\n${LAST} One.\n`,
			2_000,
			2,
			[rootNode(BASE), sentNode(0)],
		);
		s.run(() => s.history.restoreVersion(ROOT));
		await refuseCommit(node(THEIRS, sentNode(0).nodeId, THEIR_TEXT), 3);
		await untilJoined();

		expect(handle.text).toBe(THEIR_TEXT);
		expect(s.history.currentNodeId).toBe(THEIRS);
		expect(commits()).toHaveLength(2);
		s.unmount();
	});

	it("joins the text the other window saved ahead of its last node", async () => {
		const { s, handle } = open();
		const ahead = `${CHANGED}\n\n${LAST}\n\nNot in a node yet.\n`;
		s.type(`${FIRST}\n\n${LAST} Mine.\n`);
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT), 2, {
			...serverAt(THEIRS, ahead, 2),
			updatedAt: 9_000,
		});
		await untilJoined();

		const merged = `${CHANGED}\n\n${LAST} Mine.\n\nNot in a node yet.\n`;
		expect(handle.text).toBe(merged);
		expect(s.projectedMarkdown).toBe(merged);
		expect(loadDraft(DOC_ID)?.markdown).toBe(merged);
		const [, held] = commits();
		expect(held).toMatchObject({
			markdown: ahead,
			expectedHeadNodeId: THEIRS,
		});
		await ackHeadCommit(sentNode(1).nodeId, ahead, 10_000, 3, [
			...(dagRows ?? []),
			sentNode(1),
		]);
		await untilJoined();
		expect(commits().at(-1)).toMatchObject({
			markdown: merged,
			expectedHeadNodeId: sentNode(1).nodeId,
		});
		expect(handle.text).toBe(merged);
		s.unmount();
	});

	it("does not bring back a word the other window took out of text both had", async () => {
		const { s, handle } = open("Start\n");
		const shared = "Start with some shared words\n";
		s.render({ ...serverAt(ROOT, shared, 1), updatedAt: 2_000 });
		await untilJoined();
		expect(handle.text).toBe(shared);

		s.type("Start with some shared words mine\n");
		await settle(600);
		const theirs = node(THEIRS, ROOT, "Start with shared words\n");
		await refuseCommit(theirs);
		await refuseCommit(theirs);
		await untilJoined();

		expect(handle.text).toBe("Start with shared words mine\n");
		s.unmount();
	});

	it("still joins after a letter was typed and taken back during the save", async () => {
		const { s, handle } = open();
		const mine = `${FIRST}\n\n${LAST} Mine.\n`;
		s.type(mine);
		await settle(600);
		s.type(`${FIRST}\n\n${LAST} Mine.x\n`);
		s.type(mine);
		await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT));
		await untilJoined();

		expect(handle.text).toBe(`${CHANGED}\n\n${LAST} Mine.\n`);
		expect(commits()).toHaveLength(2);
		s.unmount();
	});

	it("a reload between the refusal and the join keeps the words in History and says so", async () => {
		const { s } = open();
		const mine = `${FIRST}\n\n${LAST} Mine.\n`;
		s.type(mine);
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT));
		expect(loadDraft(DOC_ID)?.markdown).toBe(mine);
		const refused = sentNode(0).nodeId;
		s.unmount();

		const reopened = mountStudio(fakeHandle());
		reopened.render(serverAt(THEIRS, THEIR_TEXT, 2));
		await untilJoined();
		expect(reopened.sync.draftConflict).toEqual({
			kind: "in-history",
			nodeId: refused,
		});
		expect(reopened.history.materializeAt(refused)).toBe(mine);
		reopened.unmount();
	});

	it("a reload before the server has the joined text brings that text back", async () => {
		const { s } = open();
		s.type(`${FIRST}\n\n${LAST} Mine.\n`);
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT));
		await untilJoined();
		s.unmount();

		const handle = fakeHandle();
		const reopened = mountStudio(handle);
		reopened.render(serverAt(THEIRS, THEIR_TEXT, 2));
		await untilJoined();
		expect(handle.text).toBe(`${CHANGED}\n\n${LAST} Mine.\n`);
		expect(reopened.sync.draftConflict).toBeNull();
		reopened.unmount();
	});

	it("goes on when the text both windows started from is gone", async () => {
		const { s, handle } = open("Base.\n");
		const old = node("01OLDBRANCHNODE0000000000", ROOT, "Old.\n");
		dagRows = [rootNode("Base.\n"), old];
		s.render(serverAt(old.nodeId, "Old.\n", 2));
		await untilJoined();
		s.type("Old. Mine.\n");
		await settle(600);
		dagRows = [rootNode("Base.\n")];
		await refuseCommit(node(THEIRS, ROOT, "Theirs.\n"), 3);
		await untilJoined();

		expect(handle.text).toBe("Old. Mine.\n");
		expect(toasts.at(-1)).toBe(KEPT);
		expect(s.history.materializeAt(THEIRS)).toBe("Theirs.\n");
		expect(commits().at(-1)).toMatchObject({
			markdown: "Old. Mine.\n",
			expectedHeadNodeId: THEIRS,
		});
		const joined = sentNode(1);
		await ackHeadCommit(joined.nodeId, "Old. Mine.\n", 4_000, 4, [
			...(dagRows ?? []),
			joined,
		]);
		expect(s.syncStatus).toBe("saved");
		expect(s.history.getHeadNodeId()).toBe(joined.nodeId);
		s.unmount();
	});

	it("shows the exact text of a refused edit whose parent retention deleted", async () => {
		const { s, handle } = open("Base.\n");
		const old = node("01OLDBRANCHNODE0000000000", ROOT, "Old.\n");
		dagRows = [rootNode("Base.\n"), old];
		s.render(serverAt(old.nodeId, "Old.\n", 2));
		await untilJoined();
		s.type("Old. Mine.\n");
		await settle(600);
		const refused = sentNode(0);
		expect(refused.snapshot).toBeUndefined();
		const theirs = node(THEIRS, ROOT, "Theirs.\n");
		dagRows = [rootNode("Base.\n")];
		await refuseCommit(theirs, 3);
		dagRows = [
			rootNode("Base.\n"),
			theirs,
			{ ...refused, snapshot: "Old. Mine.\n" },
		];
		s.render(serverAt(THEIRS, "Theirs.\n", 3));

		expect(s.history.materializeAt(refused.nodeId)).toBe("Old. Mine.\n");
		await untilJoined();
		s.run(() => s.history.navigateTo(THEIRS));
		expect(handle.text).toBe("Theirs.\n");
		s.run(() => s.history.navigateTo(refused.nodeId));
		expect(handle.text).toBe("Old. Mine.\n");
		s.run(() => s.history.navigateTo(THEIRS));
		s.run(() => s.history.restoreVersion(refused.nodeId));
		expect(handle.text).toBe("Old. Mine.\n");
		s.unmount();
	});

	it("leaves the draft alone when the text of an old edit cannot be read any more", async () => {
		const { s, handle } = open("Draft.\n");
		const cutOff = {
			...node("01CUTOFFNODE0000000000000", "deleted", ""),
			snapshot: undefined,
		};
		dagRows = [rootNode("Draft.\n"), cutOff];
		s.render(serverAt(ROOT, "Draft.\n", 1));
		await settle();
		mutationCalls.length = 0;

		expect(s.history.materializeAt(cutOff.nodeId)).toBeNull();
		s.run(() => s.history.navigateTo(cutOff.nodeId));
		s.run(() => s.history.restoreVersion(cutOff.nodeId));
		expect(handle.text).toBe("Draft.\n");
		expect(s.history.currentNodeId).toBe(ROOT);
		expect(mutationCalls).toEqual([]);
		expect(toasts).toEqual([
			"This edit can't be opened. A part of its history is gone.",
			"This edit can't be opened. A part of its history is gone.",
		]);
		s.unmount();
	});

	describe("the notice when words typed here leave the screen", () => {
		/** Types in this window, and the server takes it. */
		async function save(
			s: ReturnType<typeof open>["s"],
			markdown: string,
			revision = 2,
		): Promise<HistoryNode> {
			s.type(markdown);
			await settle(600);
			const saved = sentNode(commits().length - 1);
			await settleSavesAhead();
			await respond(
				NAMES.commitEdit,
				{
					committed: true,
					headNodeId: saved.nodeId,
					updatedAt: 1_000 * revision,
					pointerRevision: revision,
				},
				{
					server: serverAt(saved.nodeId, markdown, revision),
					dag: [...(dagRows ?? []), saved],
				},
			);
			await settle();
			return saved;
		}

		async function follow(
			s: ReturnType<typeof open>["s"],
			markdown: string,
			revision: number,
			nodeId = `01THEIRSNODE00000000000${revision}`,
		): Promise<void> {
			dagRows = [...(dagRows ?? []), node(nodeId, ROOT, markdown)];
			s.render(serverAt(nodeId, markdown, revision));
			await untilJoined();
		}

		it.each([
			["replaced", "Start theirs\n", REPLACED],
			["removed", "Start\n", REPLACED],
			["replaced in part", "Start my words theirs\n", REPLACED],
			["kept", "Start my own words theirs\n", ""],
			["moved", "My start: my own words\n\nStart\n", ""],
		])("says so only when they did: %s", async (_name, theirs, words) => {
			const { s, handle } = open("Start\n");
			await save(s, "Start my own words\n");
			await follow(s, theirs, 3);
			expect(handle.text).toBe(theirs);
			expect(toasts).toEqual([ADOPTED + words]);
			s.unmount();
		});

		it("says nothing about words that other windows typed", async () => {
			const { s } = open("Start\n");
			await save(s, "Mine. Start\n");
			await follow(s, "Mine. Start theirs\n", 3);
			await follow(s, "Mine. Start\n", 4);
			await follow(s, "Mine.\n", 5);
			expect(toasts).toEqual([ADOPTED, ADOPTED, ADOPTED]);

			await follow(s, "Start\n", 6);
			await follow(s, "Start again\n", 7);
			expect(toasts.slice(3)).toEqual([ADOPTED + REPLACED, ADOPTED]);
			s.unmount();
		});

		it("says nothing about words that this window took back itself", async () => {
			const { s } = open("Start\n");
			await save(s, "Start mine\n");
			await save(s, "Start\n", 3);
			await follow(s, "Theirs\n", 4);
			expect(toasts).toEqual([ADOPTED]);
			s.unmount();
		});

		describe("after this window moved to other text", () => {
			const N1 = "01HISTORYNODE000000000001";
			const N2 = "01HISTORYNODE000000000002";

			function openAt(nodeId: string, texts: Record<string, string>) {
				dagRows = Object.entries(texts).map(([id, text]) =>
					id === ROOT ? rootNode(text) : node(id, ROOT, text),
				);
				const handle = fakeHandle();
				const s = mountStudio(handle);
				s.render(serverAt(nodeId, texts[nodeId] ?? "", 1));
				return { s, handle };
			}

			async function acceptMove(
				s: ReturnType<typeof open>["s"],
				nodeId: string,
				markdown: string,
				revision: number,
			) {
				await settleSavesAhead();
				await respond(
					NAMES.updatePointer,
					{
						applied: true,
						currentNodeId: nodeId,
						updatedAt: 1_000 * revision,
						pointerRevision: revision,
					},
					{ server: serverAt(nodeId, markdown, revision) },
				);
				await settle();
				expect(s.history.currentNodeId).toBe(nodeId);
			}

			it("an undo does not make the older text its own", async () => {
				const { s, handle } = openAt(N1, {
					[ROOT]: "First version.\n",
					[N1]: "Second version.\n",
				});
				await settle();
				s.run(() => s.history.undo());
				await settleSavesAhead();
				const after = node(N2, N1, "Second version. More.\n");
				await respond(
					NAMES.updatePointer,
					{
						applied: false,
						currentNodeId: N2,
						updatedAt: null,
						pointerRevision: 2,
					},
					{
						server: serverAt(N2, "Second version. More.\n", 2),
						dag: [...(dagRows ?? []), after],
					},
				);
				await untilJoined();
				expect(handle.text).toBe("Second version. More.\n");
				expect(toasts).toEqual([ADOPTED]);
				s.unmount();
			});

			it("counts words that are typed again after a restore", async () => {
				const { s } = openAt(N1, {
					[ROOT]: "Start.\n",
					[N1]: "Start. Alpha.\n",
				});
				await settle();
				s.run(() => s.history.restoreVersion(ROOT));
				const restored = sentNode(0);
				await ackHeadCommit(restored.nodeId, "Start.\n", 2_000, 2, [
					...(dagRows ?? []),
					restored,
				]);
				await settle();
				await save(s, "Start. Alpha.\n", 3);
				await follow(s, "Start. Beta.\n", 4);
				expect(toasts).toEqual([ADOPTED + REPLACED]);
				s.unmount();
			});

			it("a choice in History does not make that text its own", async () => {
				const { s } = openAt(ROOT, {
					[ROOT]: "Chapter A.\n",
					[N1]: "Chapter B.\n",
				});
				await settle();
				s.run(() => s.history.navigateTo(N1));
				await acceptMove(s, N1, "Chapter B.\n", 2);
				await save(s, "Chapter B. Mine.\n", 3);
				await follow(s, "Chapter C. Mine.\n", 4);
				expect(toasts).toEqual([ADOPTED]);
				await follow(s, "Chapter C.\n", 5);
				expect(toasts.slice(1)).toEqual([ADOPTED + REPLACED]);
				s.unmount();
			});

			it("a refused write that the writer gave up does not make its text own", async () => {
				const { s, handle } = openAt(ROOT, {
					[ROOT]: "First.\n",
					[N2]: "Server two.\n",
				});
				await settle();
				s.run(() => s.history.navigateTo(N2));
				await settleSavesAhead();
				await refuseNext(NAMES.updatePointer);
				s.render(serverAt(N2, "Server two.\n", 2));
				s.run(() => s.history.resolveBlockedWrite());
				await untilJoined();
				toasts = [];
				await follow(s, "Server three.\n", 3);
				expect(handle.text).toBe("Server three.\n");
				expect(toasts).toEqual([ADOPTED]);
				s.unmount();
			});
		});

		it("says so beside a join that keeps the newest words", async () => {
			const { s, handle } = open();
			await save(s, `Mine first.\n\n${LAST}\n`);
			s.type(`Mine first.\n\n${LAST} Mine last.\n`);
			await settle(600);
			await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT), 3);
			await untilJoined();
			expect(handle.text).toBe(`${CHANGED}\n\n${LAST} Mine last.\n`);
			expect(toasts).toEqual([JOINED + REPLACED]);
			s.unmount();
		});
	});

	describe("when a part of the history is gone", () => {
		const CUT_OFF = "01CUTOFFNODE0000000000000";
		const cutOff = {
			...node(CUT_OFF, "deleted", ""),
			patch: JSON.stringify({ from: 0, to: 0, insert: "Wrong. " }),
			snapshot: undefined,
		};
		const GONE = "This edit can't be opened. A part of its history is gone.";

		function openOn(server: Partial<ServerDoc>, handle = fakeHandle()) {
			dagRows = [rootNode("Draft.\n"), cutOff];
			const s = mountStudio(handle);
			s.render({ ...serverAt(CUT_OFF, "Real text.\n", 2), ...server });
			return { s, handle };
		}

		it.each([
			["its own", CUT_OFF],
			["unknown", undefined],
		])("opens with the server's text when its head is %s", async (_name, markdownHeadNodeId) => {
			const { s, handle } = openOn({ markdownHeadNodeId });
			await untilJoined();
			expect(s.projectedMarkdown).toBe("Real text.\n");
			expect(handle.text).toBe("Real text.\n");
			expect(commits()).toEqual([]);

			s.type("Mine.\n");
			await settle(600);
			const stored = await acceptAll();
			const texts = stored.map(({ nodeId }) => s.history.materializeAt(nodeId));
			expect(texts).toEqual(["Draft.\n", null, "Real text.\n", "Mine.\n"]);
			expect(commits().at(-1)?.markdown).toBe("Mine.\n");
			expect(handle.text).toBe("Mine.\n");

			s.run(() => s.history.undo());
			expect(handle.text).toBe("Real text.\n");
			s.unmount();
		});

		it("shows what another window saves later on such a head, once", async () => {
			const { s, handle } = openOn({});
			await untilJoined();
			s.render(serverAt(CUT_OFF, "Real text, more.\n", 3));
			await untilJoined();
			await untilJoined();
			expect(handle.text).toBe("Real text, more.\n");
			expect(toasts).toEqual([ADOPTED]);
			s.unmount();
		});

		it("follows a head it cannot read only when the server's text belongs to it", async () => {
			const { s, handle } = open("Draft.\n");
			await settle();
			const child = {
				...cutOff,
				nodeId: "01ONCUTOFFNODE00000000000",
				parentNodeId: CUT_OFF,
			};
			dagRows = [rootNode("Draft.\n"), cutOff, child];
			const moved = serverAt(child.nodeId, "Real text.\n", 2);
			s.render({ ...moved, markdownHeadNodeId: undefined });
			await untilJoined();
			expect(handle.text).toBe("Draft.\n");
			expect(s.projectedMarkdown).toBe("Draft.\n");
			expect(s.history.currentNodeId).toBe(ROOT);
			expect(toasts).toEqual([]);
			expect(vi.getTimerCount()).toBe(0);

			s.render({ ...moved, updatedAt: 3_000 });
			await untilJoined();
			expect(handle.text).toBe("Real text.\n");
			expect(s.history.currentNodeId).toBe(child.nodeId);
			expect(toasts).toEqual([ADOPTED]);

			s.type("Real text. Mine.\n");
			await settle(600);
			const stored = await acceptAll();
			expect(
				stored.slice(3).map(({ nodeId }) => s.history.materializeAt(nodeId)),
			).toEqual(["Real text.\n", "Real text. Mine.\n"]);
			s.unmount();
		});

		it("keeps words typed here when the head that won cannot be read", async () => {
			const { s, handle } = open("Draft.\n");
			s.type("Draft. Mine.\n");
			await settle(600);
			await refuseCommit(cutOff, 2, {
				...serverAt(CUT_OFF, "Real text.\n", 2),
				markdownHeadNodeId: undefined,
			});
			await untilJoined();
			expect(handle.text).toBe("Draft. Mine.\n");
			expect(s.history.materializeAt(sentNode(0).nodeId)).toBe(
				"Draft. Mine.\n",
			);
			s.unmount();
		});

		it("brings back unsent text that was written on an edit it cannot read", async () => {
			saveDraft(DOC_ID, "My unsent paragraph.\n", "draft-1", {
				kind: "draft",
				baseNodeIds: [CUT_OFF],
				serverHeadNodeIds: [CUT_OFF],
			});
			dagRows = [rootNode("Draft.\n"), cutOff, node(THEIRS, ROOT, "Theirs.\n")];
			const handle = fakeHandle();
			const s = mountStudio(handle);
			s.render(serverAt(THEIRS, "Theirs.\n", 3));
			await settle();
			expect(handle.text).toBe("My unsent paragraph.\n");
			expect(loadDraft(DOC_ID)?.markdown).toBe("My unsent paragraph.\n");
			const stored = await acceptAll();
			expect(s.history.materializeAt(stored.at(-1)?.nodeId ?? "")).toBe(
				"My unsent paragraph.\n",
			);
			s.unmount();
		});

		it("keeps both texts when unsent text covers the text of a head it cannot read", async () => {
			saveDraft(DOC_ID, "My unsent paragraph.\n", "draft-1", {
				kind: "draft",
				baseNodeIds: [CUT_OFF],
				serverHeadNodeIds: [CUT_OFF],
			});
			const { s, handle } = openOn({});
			await settle();
			expect(handle.text).toBe("My unsent paragraph.\n");
			const stored = await acceptAll();
			expect(
				stored.slice(2).map(({ nodeId }) => s.history.materializeAt(nodeId)),
			).toEqual(["Real text.\n", "My unsent paragraph.\n"]);
			s.unmount();
		});

		it.each([
			["a new one", false],
			["one that an older version stored without its text", true],
		])("stores a second unsent text so that it can be read: %s", async (_name, isStoredWithoutText) => {
			const lineage = {
				baseNodeIds: [CUT_OFF],
				serverHeadNodeIds: [CUT_OFF],
			};
			localStorage.setItem(
				`recto:draft:${DOC_ID}:kept-kept-1`,
				JSON.stringify({
					markdown: "Kept text.\n",
					updatedAt: 1,
					projectionId: "kept-1",
					projectionKind: "draft",
					...lineage,
				}),
			);
			saveDraft(DOC_ID, "Newest text.\n", "draft-1", {
				kind: "draft",
				...lineage,
			});
			const handle = fakeHandle();
			const earlier = { ...cutOff, nodeId: "kept-1", parentNodeId: CUT_OFF };
			dagRows = [
				rootNode("Draft.\n"),
				cutOff,
				...(isStoredWithoutText ? [earlier] : []),
			];
			const s = mountStudio(handle);
			s.render(serverAt(CUT_OFF, "Real text.\n", 2));
			await settle();
			const appended = lastCallTo(NAMES.appendNode)?.args ?? {};
			expect(appended.snapshot).toBe("Kept text.\n");
			expect(s.history.materializeAt(String(appended.nodeId))).toBe(
				"Kept text.\n",
			);
			expect(appended.nodeId === "kept-1").toBe(!isStoredWithoutText);
			s.unmount();
		});

		it("keeps the text on screen when the writer gives up a write and the head cannot be read", async () => {
			const { s, handle } = open("Draft.\n");
			s.type("Draft. Mine.\n");
			await settle(600);
			await settleSavesAhead();
			await refuseNext(NAMES.commitEdit);
			dagRows = [rootNode("Draft.\n"), cutOff];
			s.render(serverAt(CUT_OFF, "Real text.\n", 2));
			await settle();
			s.run(() => s.history.resolveBlockedWrite());
			await untilJoined();
			expect(handle.text).toBe("Draft. Mine.\n");
			expect(s.projectedMarkdown).toBe("Draft. Mine.\n");
			const stored = await acceptAll();
			expect(
				stored.slice(2).map(({ nodeId }) => s.history.materializeAt(nodeId)),
			).toEqual(["Draft. Mine.\n"]);
			s.unmount();
		});

		it.each([
			["undo", true, 0],
			["undo, after typing", false, 2],
		])("says that the text is gone and saves nothing on %s", async (_name, isIdle, saved) => {
			const { s, handle } = openOn({});
			await untilJoined();
			if (!isIdle) s.type("Real text. Mine.\n");
			s.run(() => s.history.undo());
			expect(s.history.nodes).toHaveLength(2 + saved);
			expect(toasts).toEqual(isIdle ? [GONE] : []);
			expect(handle.text).toBe("Real text.\n");
			expect(s.history.currentNodeId === CUT_OFF).toBe(isIdle);
			s.unmount();
		});

		it("never saves empty text when the head moves to an earlier window's edit", async () => {
			const earlier = node(THEIRS, CUT_OFF, "Earlier.\n");
			saveDraft(DOC_ID, "Real text.\n", "draft-1", {
				kind: "draft",
				baseNodeIds: [CUT_OFF],
				serverHeadNodeIds: [CUT_OFF, THEIRS],
			});
			const { s, handle } = openOn({});
			dagRows = [...(dagRows ?? []), earlier];
			s.render(serverAt(THEIRS, "Earlier.\n", 3));
			await settle(600);
			await settleSavesAhead();
			expect(outstanding().map(({ args }) => args.markdown)).toEqual([
				"Real text.\n",
			]);
			expect(callsTo(NAMES.updatePointer)).toEqual([]);
			expect(handle.text).toBe("Real text.\n");
			s.unmount();
		});

		describe("empty unsent text on empty server text", () => {
			async function openEmpty(serverHeadNodeIds = [CUT_OFF]) {
				saveDraft(DOC_ID, "", "draft-1", {
					kind: "draft",
					baseNodeIds: [CUT_OFF],
					serverHeadNodeIds,
				});
				const opened = openOn({ markdown: "" });
				await settle(600);
				return opened;
			}

			it("is stored, and the document is saved", async () => {
				const { s, handle } = await openEmpty();
				await acceptAll();
				await settle();
				expect(commits().map(({ markdown }) => markdown)).toEqual([""]);
				expect(sentNode(0).snapshot).toBe("");
				expect(s.syncStatus).toBe("saved");
				expect(loadDraft(DOC_ID)).toBeNull();
				expect(s.history.commitWriting('{"ghosts":[]}', "")).not.toBeNull();
				await acceptAll();

				const theirs = node(THEIRS, sentNode(1).nodeId, "Window B text.\n");
				dagRows = [...(dagRows ?? []), theirs];
				s.render(serverAt(THEIRS, "Window B text.\n", 900));
				await untilJoined();
				expect(handle.text).toBe("Window B text.\n");
				s.unmount();
			});

			it("is stored when the head moves to an earlier window's edit", async () => {
				const { s } = await openEmpty([CUT_OFF, THEIRS]);
				dagRows = [...(dagRows ?? []), node(THEIRS, CUT_OFF, "Earlier.\n")];
				s.render(serverAt(THEIRS, "Earlier.\n", 3));
				await settle(600);
				expect(commits().map(({ markdown }) => markdown)).toEqual([""]);
				s.unmount();
			});
		});

		it("opens empty server text as a saved draft", async () => {
			const { s, handle } = openOn({ markdown: "" });
			s.type("Mine.\n");
			await settle(600);
			const stored = await acceptAll();
			expect(
				stored.slice(2).map(({ nodeId }) => s.history.materializeAt(nodeId)),
			).toEqual(["", "Mine.\n"]);
			s.run(() => s.history.undo());
			expect(handle.text).toBe("");
			s.unmount();
		});

		it("joins another window's text after the writer gave up a write on such a head", async () => {
			const { s, handle } = open("Start.\n");
			s.type("Start. Blocked.\n");
			await settle(600);
			await settleSavesAhead();
			await refuseNext(NAMES.commitEdit, "Too large", "too_large");
			dagRows = [rootNode("Start.\n"), cutOff];
			s.render(serverAt(CUT_OFF, "Middle.\n", 2));
			handle.text = "Middle.\n";
			s.run(() => s.history.resolveBlockedWrite());
			s.type("Middle.\n\nFrom A.\n");
			await settle(600);
			const first = node(THEIRS, CUT_OFF, "Middle.\n");
			const theirs = node(THEIRS_NEXT, THEIRS, "From B.\n\nMiddle.\n");
			dagRows = [...(dagRows ?? []), first];
			await refuseCommit(theirs, 3);
			await refuseCommit(theirs, 3);
			await untilJoined();
			expect(handle.text).toBe("From B.\n\nMiddle.\n\nFrom A.\n");
			expect(toasts.at(-1)).toBe(JOINED);
			s.unmount();
		});

		it.each([
			["a head it cannot read", CUT_OFF],
			["a head with a saved draft", ROOT],
		])("neither loads the text again nor says so when only the time moved, on %s", async (_name, headNodeId) => {
			const { s, handle } = openOn({
				currentNodeId: headNodeId,
				markdownHeadNodeId: headNodeId,
			});
			await untilJoined();
			const seeds = handle.seeds.length;
			s.render({
				...serverAt(headNodeId, "Real text.\n", 2),
				updatedAt: 9_000,
			});
			await untilJoined();
			expect(handle.seeds).toHaveLength(seeds);
			expect(toasts).toEqual([]);
			expect(commits()).toEqual([]);
			expect(s.history.getHeadNodeId()).toBe(headNodeId);

			s.type("Real text. Mine.\n");
			await settle(600);
			expect(textsAfter(s.history, 2)).toEqual([
				"Real text.\n",
				"Real text. Mine.\n",
			]);
			s.unmount();
		});

		it("does not store typed words as an edit when a click opens nothing", async () => {
			const { s, handle } = open("Draft.\n");
			dagRows = [rootNode("Draft.\n"), cutOff];
			s.render(serverAt(ROOT, "Draft.\n", 1));
			await settle();
			s.type("Draft. Still typing.\n");
			s.run(() => s.history.navigateTo(CUT_OFF));
			expect(toasts).toEqual([GONE]);
			expect(s.history.currentNodeId).toBe(ROOT);
			expect(commits()).toEqual([]);
			expect(handle.text).toBe("Draft. Still typing.\n");
			s.unmount();
		});
	});

	describe("when the head is not in the loaded history yet", () => {
		const LATE = "01LATENODE000000000000000";
		const LATER = "01LATERNODE00000000000000";
		const healthy = node(LATE, ROOT, "Late text.\n");
		const cutOff = { ...node(LATE, "deleted", ""), snapshot: undefined };

		beforeEach(() => () => {
			isLoadingMore = false;
		});

		function openEarly(server: Partial<ServerDoc> = {}) {
			dagRows = [rootNode("Draft.\n")];
			const handle = fakeHandle();
			const s = mountStudio(handle);
			let doc = { ...serverAt(LATE, "Late text.\n", 2), ...server };
			s.render(doc);
			const load = (...rows: HistoryNode[]) => {
				dagRows = [...(dagRows ?? []), ...rows];
				s.render({ ...doc });
			};
			const move = (next: ServerDoc) => {
				doc = next;
				s.render(doc);
			};
			const expectWaiting = () => {
				expect(s.projectedMarkdown).toBeNull();
				expect(s.history.currentNodeId).toBeNull();
				expect(handle.seeds).toEqual([]);
				expect(mutationCalls).toEqual([]);
				expect(toasts).toEqual([]);
			};
			return { s, handle, load, move, expectWaiting };
		}

		it.each([
			["can be read", healthy, LATE, ["Late text. Mine.\n"]],
			[
				"cannot be read",
				cutOff,
				undefined,
				["Late text.\n", "Late text. Mine.\n"],
			],
		])("waits for a head that loads one answer later and %s", async (_name, row, markdownHeadNodeId, saved) => {
			const { s, handle, load, expectWaiting } = openEarly({
				markdownHeadNodeId,
			});
			await settle(2_900);
			expectWaiting();

			load(row);
			expect(handle.seeds).toEqual(["Late text.\n"]);
			await untilJoined();
			expect(commits()).toEqual([]);
			expect(toasts).toEqual([]);

			s.type("Late text. Mine.\n");
			await settle(600);
			await acceptAll();
			expect(textsAfter(s.history, 2)).toEqual(saved);
			s.run(() => s.history.undo());
			expect(handle.text).toBe("Late text.\n");
			s.unmount();
		});

		it("goes on waiting when another window moves the head again", async () => {
			const { s, handle, load, move, expectWaiting } = openEarly();
			await settle(2_000);
			move(serverAt(LATER, "Later text.\n", 3));
			await settle(2_000);
			expectWaiting();

			load(healthy, node(LATER, LATE, "Later text.\n"));
			expect(handle.seeds).toEqual(["Later text.\n"]);
			expect(s.history.currentNodeId).toBe(LATER);
			s.unmount();
		});

		it("opens like a head it cannot read when the head never loads", async () => {
			const { s, handle, expectWaiting } = openEarly({
				markdownHeadNodeId: undefined,
			});
			await settle(2_900);
			expectWaiting();
			await settle(100);
			expect(handle.seeds).toEqual(["Late text.\n"]);
			s.run(() => s.history.undo());
			expect(toasts).toEqual([
				"This edit can't be opened. A part of its history is gone.",
			]);
			expect(s.history.nodes).toHaveLength(1);

			s.type("Mine.\n");
			await settle(600);
			await acceptAll();
			expect(textsAfter(s.history, 1)).toEqual(["Late text.\n", "Mine.\n"]);
			expect(sentNode(0)).toMatchObject({
				parentNodeId: LATE,
				snapshot: "Late text.\n",
			});
			s.run(() => s.history.undo());
			expect(handle.text).toBe("Late text.\n");
			expect(handle.seeds).toHaveLength(2);
			s.unmount();
		});

		it("does not count the time while a part of the history still loads", async () => {
			const { s, handle, load, expectWaiting } = openEarly();
			await settle(1_000);
			isLoadingMore = true;
			load();
			await settle(20_000);
			expectWaiting();
			isLoadingMore = false;
			load();
			await settle(2_900);
			expectWaiting();
			await settle(100);
			expect(handle.seeds).toEqual(["Late text.\n"]);
			s.unmount();
		});

		it.each([
			["loads", healthy],
			["never loads", null],
		])("keeps unsent text and the other window's text when the head %s", async (_name, row) => {
			saveDraft(DOC_ID, "Late text. Offline.\n", "draft-1", {
				kind: "draft",
				baseNodeIds: [LATE, ROOT],
				serverHeadNodeIds: [LATE],
			});
			const { s, handle, load, expectWaiting } = openEarly({
				markdown: "Late text. Theirs.\n",
			});
			await settle(2_900);
			expectWaiting();
			expect(loadDraft(DOC_ID)?.markdown).toBe("Late text. Offline.\n");

			if (row) load(row);
			else await settle(100);
			await settle(700);
			expect(handle.text).toBe("Late text. Offline.\n");
			expect(callsTo(NAMES.updatePointer)).toEqual([]);
			await acceptAll();
			expect(textsAfter(s.history, row ? 2 : 1)).toEqual([
				"Late text. Theirs.\n",
				"Late text. Offline.\n",
			]);
			expect(sentNode(0).parentNodeId).toBe(LATE);
			s.unmount();
		});

		it("leaves a second unsent text in storage until the head loads", async () => {
			const key = `recto:draft:${DOC_ID}:kept-kept-1`;
			const lineage = { baseNodeIds: [LATE], serverHeadNodeIds: [LATE] };
			localStorage.setItem(
				key,
				JSON.stringify({
					markdown: "Kept text.\n",
					updatedAt: 1,
					projectionId: "kept-1",
					projectionKind: "draft",
					...lineage,
				}),
			);
			saveDraft(DOC_ID, "Newest text.\n", "draft-1", {
				kind: "draft",
				...lineage,
			});
			const { s, load, expectWaiting } = openEarly();
			await settle(2_900);
			expectWaiting();
			expect(localStorage.getItem(key)).toContain("Kept text.");

			load(healthy);
			await settle(700);
			expect(lastCallTo(NAMES.appendNode)?.args.nodeId).toBe("kept-1");
			expect(s.history.materializeAt("kept-1")).toBe("Kept text.\n");
			s.unmount();
		});

		it("sends an unsent undo only when the head loads", async () => {
			saveDraft(DOC_ID, "Draft.\n", "move-1", {
				kind: "pointer",
				pointerNodeId: ROOT,
				baseNodeIds: [ROOT],
				serverHeadNodeIds: [LATE],
			});
			const { s, handle, load, expectWaiting } = openEarly();
			await settle(2_900);
			expectWaiting();
			expect(loadDraft(DOC_ID)?.pointerNodeId).toBe(ROOT);

			load(healthy);
			await settle(700);
			expect(handle.text).toBe("Draft.\n");
			expect(lastCallTo(NAMES.updatePointer)?.args).toMatchObject({
				currentNodeId: ROOT,
				expectedPointerRevision: 2,
			});
			s.unmount();
		});

		it("joins against the text that another window saved ahead of the head", async () => {
			const ahead = "Para 1. B1.\n\nPara 2.\n";
			const { s, handle, load } = openEarly({ markdown: ahead });
			await settle(1_000);
			load(node(LATE, ROOT, "Para 1.\n\nPara 2.\n"));
			expect(handle.text).toBe(ahead);
			s.type("Para 1. B1.\n\nPara 2. From A.\n");
			await settle(600);
			const theirs = node(THEIRS, LATE, "Para 1. B2.\n\nPara 2.\n");
			await refuseCommit(theirs, 3);
			await refuseCommit(theirs, 3);
			await untilJoined();
			expect(handle.text).toBe("Para 1. B2.\n\nPara 2. From A.\n");
			s.unmount();
		});

		it("says nothing when the head loads after the wait is over", async () => {
			const { s, handle, load } = openEarly();
			await settle(3_000);
			load(healthy);
			await untilJoined();
			expect(handle.seeds).toEqual(["Late text.\n"]);
			expect(toasts).toEqual([]);

			s.type("Late text. Mine.\n");
			await settle(600);
			expect(textsAfter(s.history, 2)).toEqual(["Late text. Mine.\n"]);
			s.unmount();
		});

		it("shows what another window saves later on a head that never loads", async () => {
			const { s, handle, move } = openEarly();
			await settle(3_000);
			move(serverAt(LATE, "Late text, more.\n", 3));
			await untilJoined();
			await untilJoined();
			expect(handle.text).toBe("Late text, more.\n");
			expect(toasts).toEqual([ADOPTED]);
			expect(commits()).toEqual([]);
			s.unmount();
		});

		it("goes on after the writer gives up a write on a head that never loads", async () => {
			const { s, handle } = openEarly();
			await settle(3_000);
			s.type("Late text. Mine.\n");
			await settle(600);
			await settleSavesAhead();
			await refuseNext(NAMES.commitEdit, "Too large", "too_large");
			s.run(() => s.history.resolveBlockedWrite());
			expect(handle.text).toBe("Late text. Mine.\n");
			await settle(600);
			await acceptAll();
			expect(textsAfter(s.history, 1)).toEqual(["Late text. Mine.\n"]);
			expect(s.syncStatus).toBe("saved");
			s.unmount();
		});
	});

	describe.each([
		["390 KB of short lines", `\`\`\`\n${"a\n".repeat(195_000)}\`\`\`\n`, null],
		["900 KB", `${"a".repeat(899_999)}\n`, `X${"a".repeat(899_997)}Y\n`],
	])("a text of %s", (_size, text, changed) => {
		const HEAD = "01BIGNODE0000000000000000";
		const edited = changed ?? `${text}More.\n`;
		const name = (markdown: string) =>
			markdown === text ? "same" : markdown === edited ? "edited" : "wrong";

		it.each([
			["can be read", node(HEAD, ROOT, text), 1],
			[
				"cannot be read",
				{ ...node(HEAD, "deleted", ""), snapshot: undefined },
				2,
			],
			["never loads", null, 2],
		])("stays whole on a head that %s", async (_name, head, saved) => {
			const handle = fakeHandle();
			dagRows = [rootNode("Draft.\n"), ...(head ? [head] : [])];
			let s = mountStudio(handle);
			s.render(serverAt(HEAD, text, 2));
			if (!head) await settle(3_000);
			expect(name(handle.text)).toBe("same");
			s.type(edited);
			await settle(600);

			await acceptAll();
			s.run(() => s.history.undo());
			await acceptAll();
			expect(name(handle.text)).toBe("same");
			s.run(() => s.history.redo());
			await acceptAll();
			expect(name(handle.text)).toBe("edited");
			s.run(() => void s.history.tagVersion("Checkpoint"));
			await acceptAll();
			const tagged = String(lastCallTo(NAMES.createVersion)?.args.nodeId);
			expect(name(s.history.materializeAt(tagged) ?? "")).toBe("edited");

			expect(commits()).toHaveLength(saved);
			for (const { node: sent, markdown } of commits()) {
				const { nodeId } = sent as HistoryNode;
				expect(s.history.materializeAt(nodeId) === markdown).toBe(true);
				expect(materializeOnServer(nodeId, dagRows ?? []) === markdown).toBe(
					true,
				);
			}
			s.unmount();

			const marker = mutationCalls.length;
			const reopened = fakeHandle();
			s = mountStudio(reopened);
			s.render(serverAt(tagged, edited, 900));
			await settle();
			expect(reopened.text === edited).toBe(true);
			expect(callsSince(marker, NAMES.commitEdit)).toEqual([]);
			s.unmount();
		});
	});

	describe("when the writer gives up a write", () => {
		const CUT_OFF = "01CUTOFFNODE0000000000000";
		const cutOff = {
			...node(CUT_OFF, "deleted", ""),
			snapshot: undefined,
		};

		it.each([
			["cannot be read", [cutOff], "Short.\n"],
			["has no row", [], "Short.\n"],
			["cannot be read, and the text is empty", [cutOff], ""],
		])("sends only the text on the screen when the head %s", async (_name, rows, kept) => {
			dagRows = [rootNode("Draft.\n"), ...rows];
			const handle = fakeHandle();
			const s = mountStudio(handle);
			s.render(serverAt(CUT_OFF, "Server text.\n", 2));
			await settle();
			s.type("Server text. Edited.\n");
			await settle(600);
			await settleSavesAhead();
			await refuseNext(NAMES.commitEdit, "Too large", "too_large");
			s.type(kept);
			const sent = commits().length;

			s.run(() => s.history.resolveBlockedWrite());
			expect(
				commits()
					.slice(sent)
					.map(({ markdown }) => markdown),
			).toEqual([kept]);
			expect(sentNode(sent)).toMatchObject({
				parentNodeId: CUT_OFF,
				snapshot: kept,
				patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
			});
			await acceptAll();
			await settle();
			expect(handle.text).toBe(kept);
			expect(s.syncStatus).toBe("saved");
			expect(s.history.blockedWrite).toBeNull();
			s.unmount();
		});

		it("keeps the text while the document itself is not loaded", async () => {
			const mine = "Start. Mine.\n";
			const { s, handle } = open("Start.\n");
			s.type(mine);
			await settle(600);
			await settleSavesAhead();
			await refuseNext(NAMES.commitEdit, "Too large", "too_large");
			s.render(undefined);
			s.run(() => s.history.resolveBlockedWrite());
			await settle(600);
			expect(sentNode(1)).toMatchObject({
				parentNodeId: ROOT,
				snapshot: mine,
			});
			expect(commits()[1]?.expectedHeadNodeId).toBe(ROOT);
			s.render(serverAt(ROOT, "Start.\n", 1));
			await acceptAll();
			await settle();
			expect(handle.text).toBe(mine);
			expect(s.syncStatus).toBe("saved");
			s.unmount();
		});

		it("keeps the text while the document is open in Preview", async () => {
			const mine = "Start. Mine.\n";
			dagRows = [rootNode("Start.\n")];
			const handle = fakeHandle();
			let isEditing = true;
			const s = mountStudio(handle, { isHandleReady: () => isEditing });
			s.render(serverAt(ROOT, "Start.\n", 1));
			s.type(mine);
			await settle(600);
			await settleSavesAhead();
			await refuseNext(NAMES.commitEdit, "Too large", "too_large");
			isEditing = false;
			s.render(serverAt(ROOT, "Start.\n", 1));
			s.run(() => s.history.resolveBlockedWrite());
			await settle(600);
			expect(loadDraft(DOC_ID)?.markdown).toBe(mine);
			expect(commits()[1]).toMatchObject({ markdown: mine });
			expect(sentNode(1).parentNodeId).toBe(ROOT);
			await acceptAll();
			await settle();
			expect(s.projectedMarkdown).toBe(mine);
			expect(s.syncStatus).toBe("saved");
			s.unmount();
		});

		it.each([
			["nothing more is typed", false],
			["an edit is taken back", true],
		])("keeps the text when the new head has not loaded and %s", async (_name, isTakenBack) => {
			const mine = "Start. Mine.\n";
			const theirs = node(THEIRS, ROOT, "Start. Theirs.\n");
			const { s, handle } = open("Start.\n");
			s.type(mine);
			await settle(600);
			await settleSavesAhead();
			await refuseNext(NAMES.commitEdit, "Too large", "too_large");
			s.render(serverAt(THEIRS, "Start. Theirs.\n", 2));
			s.run(() => s.history.resolveBlockedWrite());
			if (isTakenBack) {
				s.type(`${mine}x`);
				s.type(mine);
			}
			await settle();
			expect(loadDraft(DOC_ID)?.markdown).toBe(mine);

			dagRows = [...(dagRows ?? []), theirs];
			s.render(serverAt(THEIRS, "Start. Theirs.\n", 2));
			await untilJoined();
			expect(handle.text).toBe(mine);
			const stored = await acceptAll();
			await settle();
			expect(
				stored.map((row) => materializeOnServer(row.nodeId, stored)),
			).toEqual(["Start.\n", "Start. Theirs.\n", mine]);
			expect(stored.at(-1)?.parentNodeId).toBe(THEIRS);
			expect(s.syncStatus).toBe("saved");
			expect(loadDraft(DOC_ID)).toBeNull();
			s.unmount();
		});
	});

	describe("a discard on the real server", () => {
		const CUT_OFF = "01CUTOFFNODE0000000000000";
		const BESIDE = "01BESIDENODE0000000000000";
		const MINE = "Start. Mine.\n";
		const AHEAD = "Start. Theirs. Ahead.\n";

		const storedRow = (nodeId: string, parentNodeId: string) => ({
			nodeId,
			parentNodeId,
			patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
			selection: null,
			origin: "other-device",
			createdAt: 2,
		});

		async function backend() {
			const t = limitedBackend();
			const owner = t.withIdentity(OWNER);
			const { documentId, nodeId } = await createDraft(t, "Start.\n");
			const document = async () => {
				const doc = await owner.query(api.documents.get, { documentId });
				if (!doc) throw new Error("the document is gone");
				return doc;
			};
			// SAFETY: these rows hold every field a HistoryNode reads; only the
			// query's type for a selection is wider.
			const rows = async () =>
				(await owner.query(api.docNodes.listSince, {
					documentId,
				})) as HistoryNode[];
			const asSeen = async (): Promise<ServerDoc> => {
				const doc = await document();
				return { ...doc, pointerRevision: doc.pointerRevision ?? 0 };
			};
			/** Another window's commit; a discard there sends `textSeenAt` too. */
			const commitElsewhere = async (
				id: string,
				text: string,
				seen: { textSeenAt?: number } = {},
			) => {
				const { currentNodeId } = await document();
				return await owner.mutation(api.documents.commitEdit, {
					documentId,
					node: { ...storedRow(id, currentNodeId), snapshot: text },
					markdown: text,
					wordCount: 1,
					expectedHeadNodeId: currentNodeId,
					clientMutationId: id,
					...seen,
				});
			};
			const saveAhead = async (markdown: string) => {
				const { updatedAt, currentNodeId } = await document();
				await owner.mutation(api.documents.updateMarkdown, {
					documentId,
					markdown,
					wordCount: 1,
					expectedUpdatedAt: updatedAt,
					expectedHeadNodeId: currentNodeId,
				});
			};
			/** A head as an old client or a damaged history left it. */
			const damageHead = async (hasRow: boolean, markdown: string) =>
				await t.run(async (ctx) => {
					if (hasRow) {
						await ctx.db.insert("docNodes", {
							...storedRow(CUT_OFF, "deleted"),
							documentId,
						});
					}
					const doc = await ctx.db.get(documentId);
					await ctx.db.patch(documentId, {
						currentNodeId: CUT_OFF,
						markdownHeadNodeId: CUT_OFF,
						markdown,
						updatedAt: (doc?.updatedAt ?? 0) + 1,
						pointerRevision: (doc?.pointerRevision ?? 0) + 1,
					});
				});
			const nameTextAs = async (markdownHeadNodeId: string | undefined) =>
				await t.run(
					async (ctx) => await ctx.db.patch(documentId, { markdownHeadNodeId }),
				);
			const send = (call: MutationCall) =>
				owner.mutation(makeFunctionReference<"mutation">(call.name), {
					...call.args,
					documentId,
				});
			/** Sends what the window wrote to the server, until nothing waits. */
			const answerAll = async () => {
				for (;;) {
					const call = outstanding()[0];
					if (!call) return;
					const answer = await send(call);
					await respond(call.name, answer, {
						server: await asSeen(),
						dag: await rows(),
					});
				}
			};
			const history = async () => {
				const all = await rows();
				return all.flatMap(({ nodeId }) => {
					try {
						return [materializeOnServer(nodeId, all)];
					} catch {
						return ["(cannot be read)"];
					}
				});
			};
			return {
				nodeId,
				document,
				rows,
				asSeen,
				commitElsewhere,
				saveAhead,
				damageHead,
				nameTextAs,
				send,
				answerAll,
				history,
			};
		}

		/** A window whose edit the server refused for good. */
		async function refused(server: Awaited<ReturnType<typeof backend>>) {
			const handle = fakeHandle();
			dagRows = await server.rows();
			const s = mountStudio(handle);
			s.render(await server.asSeen());
			s.type(MINE);
			await settle(600);
			expect(commits()).toHaveLength(1);
			await refuseNext(NAMES.commitEdit, "Too large", "too_large");
			return { s, handle };
		}

		async function finish(
			{ s, handle }: Awaited<ReturnType<typeof refused>>,
			server: Awaited<ReturnType<typeof backend>>,
			shown: string,
		) {
			for (let i = 0; i < 4; i++) {
				await server.answerAll();
				dagRows = await server.rows();
				s.render(await server.asSeen());
				await settle();
			}
			expect(handle.text).toBe(shown);
			expect((await server.document()).markdown).toBe(shown);
			expect(s.syncStatus).toBe("saved");
			expect(loadDraft(DOC_ID)).toBeNull();
			s.unmount();
		}

		it.each([
			["cannot be read", true, ["(cannot be read)"]],
			["has no row", false, []],
		])("keeps the server's text once in History when the head %s", async (_name, hasRow, damaged) => {
			const server = await backend();
			const window = await refused(server);
			await server.damageHead(hasRow, "Real text.\n");
			dagRows = await server.rows();
			window.s.render(await server.asSeen());
			await settle();
			window.s.run(() => window.s.history.resolveBlockedWrite());
			await finish(window, server, MINE);
			expect(await server.history()).toEqual([
				"",
				"Start.\n",
				...damaged,
				"Real text.\n",
				MINE,
			]);
		});

		it("saves a document that was too large when the writer shortens it and then discards", async () => {
			const server = await backend();
			const window = await refused(server);
			await server.saveAhead("Start. Theirs.\n");
			window.s.render(await server.asSeen());
			window.s.run(() => window.s.history.resolveBlockedWrite());
			await refuseNext(NAMES.commitEdit, "Too large", "too_large");
			expect(window.s.history.blockedWrite?.code).toBe("too_large");
			expect(window.handle.text).toBe(MINE);
			window.s.type("Mine.\n");
			await settle(600);
			expect(outstanding()).toHaveLength(0);
			window.s.run(() => window.s.history.resolveBlockedWrite());
			await finish(window, server, "Mine.\n");
			expect(await server.history()).toEqual([
				"",
				"Start.\n",
				"Start. Theirs.\n",
				"Mine.\n",
			]);
		});

		it.each([
			["no version", true, () => undefined],
			["no version, and the head has no row", false, () => undefined],
			["another version", true, (nodeId: string) => nodeId],
			["another version, and the head has no row", false, (id: string) => id],
		])("keeps the server's text once in History when that text names %s", async (_name, hasRow, named) => {
			const server = await backend();
			const window = await refused(server);
			await server.damageHead(hasRow, "Real text.\n");
			await server.nameTextAs(named(server.nodeId));
			dagRows = await server.rows();
			window.s.render(await server.asSeen());
			await settle();
			window.s.run(() => window.s.history.resolveBlockedWrite());
			await finish(window, server, MINE);
			expect(await server.history()).toEqual([
				"",
				"Start.\n",
				...(hasRow ? ["(cannot be read)"] : []),
				"Real text.\n",
				MINE,
			]);
		});

		it.each([
			["has not loaded", false],
			["has loaded", true],
		])("keeps text saved ahead of the head once in History when the head %s", async (_name, isLoaded) => {
			const server = await backend();
			const window = await refused(server);
			await server.commitElsewhere(THEIRS, "Start. Theirs.\n");
			await server.saveAhead(AHEAD);
			if (isLoaded) dagRows = await server.rows();
			window.s.render(await server.asSeen());
			window.s.run(() => window.s.history.resolveBlockedWrite());
			await finish(window, server, MINE);
			expect(await server.history()).toEqual([
				"",
				"Start.\n",
				"Start. Theirs.\n",
				AHEAD,
				MINE,
			]);
		});

		it("keeps the server's text when the window closes at once", async () => {
			const server = await backend();
			const { s } = await refused(server);
			await server.saveAhead(AHEAD);
			s.render(await server.asSeen());
			s.run(() => s.history.resolveBlockedWrite());
			s.unmount();
			for (const call of outstanding()) await server.send(call);
			expect((await server.document()).markdown).toBe(MINE);
			expect(await server.history()).toEqual(["", "Start.\n", AHEAD, MINE]);
		});

		it("shows the text saved ahead of the head when the writer took the refused edit back", async () => {
			const server = await backend();
			const window = await refused(server);
			window.s.type("Start.\n");
			await server.saveAhead(AHEAD);
			window.s.render(await server.asSeen());
			window.s.run(() => window.s.history.resolveBlockedWrite());
			await finish(window, server, AHEAD);
			expect(await server.history()).toEqual(["", "Start.\n"]);
		});

		describe("after the writer took back words that another window saved", () => {
			/** The held words became a version on the way, and that write failed. */
			async function tookBack(server: Awaited<ReturnType<typeof backend>>) {
				const handle = fakeHandle();
				dagRows = await server.rows();
				const s = mountStudio(handle);
				s.render(await server.asSeen());
				await settle();
				await server.saveAhead(AHEAD);
				s.render(await server.asSeen());
				await untilJoined();
				expect(handle.text).toBe(AHEAD);
				s.type("Start.\n");
				await settle(600);
				expect(commits()[0]?.markdown).toBe(AHEAD);
				await stumbleNext(NAMES.commitEdit);
				return { s, handle };
			}

			it("shows those words again", async () => {
				const server = await backend();
				const window = await tookBack(server);
				window.s.run(() => window.s.history.resolveBlockedWrite());
				await finish(window, server, AHEAD);
				expect(await server.history()).toEqual(["", "Start.\n"]);
			});

			it.each([
				["at once", 0],
				["later", 3_000],
			])("keeps those words in History when the writer types %s", async (_name, wait) => {
				const server = await backend();
				const window = await tookBack(server);
				window.s.run(() => window.s.history.resolveBlockedWrite());
				await settle(wait);
				window.s.type(MINE);
				await settle(600);
				await finish(window, server, MINE);
				expect(await server.history()).toEqual(["", "Start.\n", AHEAD, MINE]);
			});
		});

		describe("while the document query is behind the writes that landed", () => {
			const ONE = "Start. One.\n";

			/** One edit landed and the next was refused; the query shows neither. */
			async function behind(server: Awaited<ReturnType<typeof backend>>) {
				const handle = fakeHandle();
				dagRows = await server.rows();
				const s = mountStudio(handle);
				s.render(await server.asSeen());
				await settle();
				s.type(ONE);
				await settle(600);
				s.type(MINE);
				await settle(600);
				const landed = outstanding()[0];
				if (!landed) throw new Error("no commit went out");
				await respond(NAMES.commitEdit, await server.send(landed));
				await refuseNext(NAMES.commitEdit, "Too large", "too_large");
				return { s, handle, landed: sentNode(0).nodeId };
			}

			it.each([
				["text that is on no version", "Start. Short.\n"],
				["the text of the older version", "Start.\n"],
			])("saves %s on the newer version", async (_name, kept) => {
				const server = await backend();
				const window = await behind(server);
				window.s.type(kept);
				const sent = commits().length;
				window.s.run(() => window.s.history.resolveBlockedWrite());
				expect(commits()[sent]).toMatchObject({
					markdown: kept,
					expectedHeadNodeId: window.landed,
				});
				await finish(window, server, kept);
				expect(await server.history()).toEqual(["", "Start.\n", ONE, kept]);
			});

			it("does not go back to the older version when the screen shows the newer one", async () => {
				const server = await backend();
				const window = await behind(server);
				window.s.type(ONE);
				const seeds = window.handle.seeds.length;
				window.s.run(() => window.s.history.resolveBlockedWrite());
				await settle();
				expect(window.s.history.currentNodeId).toBe(window.landed);
				await finish(window, server, ONE);
				expect(window.handle.seeds.slice(seeds)).toEqual([]);
				expect(await server.history()).toEqual(["", "Start.\n", ONE]);
			});
		});

		it("asks to keep unseen text only for the discard, also when the discard fails", async () => {
			const server = await backend();
			const window = await refused(server);
			titleError = new Error("no title");
			expect(() =>
				window.s.run(() => window.s.history.resolveBlockedWrite()),
			).toThrow("no title");
			titleError = null;
			window.s.type(`${MINE}More.\n`);
			await settle(600);
			expect(commits().at(-1)).toMatchObject({ markdown: `${MINE}More.\n` });
			expect(commits().at(-1)?.textSeenAt).toBeUndefined();
			window.s.unmount();
		});

		it("adds nothing to History when the head's own text is all the server has", async () => {
			const server = await backend();
			const window = await refused(server);
			window.s.run(() => window.s.history.resolveBlockedWrite());
			await finish(window, server, MINE);
			expect(await server.history()).toEqual(["", "Start.\n", MINE]);
		});

		it.each([
			["before", false],
			["after", true],
		])("keeps every text once when two windows discard, the second %s it sees the first", async (_name, isSeen) => {
			const server = await backend();
			const window = await refused(server);
			await server.saveAhead(AHEAD);
			if (!isSeen) {
				window.s.render(await server.asSeen());
				window.s.run(() => window.s.history.resolveBlockedWrite());
			}
			const first = await server.commitElsewhere(BESIDE, "Start. Beside.\n", {
				textSeenAt: 0,
			});
			expect(first.committed).toBe(true);
			if (isSeen) {
				window.s.render(await server.asSeen());
				window.s.run(() => window.s.history.resolveBlockedWrite());
			}
			await finish(window, server, isSeen ? MINE : "Start. Beside. Mine.\n");
			const history = await server.history();
			expect(new Set(history).size).toBe(history.length);
			expect(history).toEqual(
				expect.arrayContaining([AHEAD, "Start. Beside.\n", MINE]),
			);
		});
	});

	it("does not take an empty screen for the server's text while the document is not loaded", async () => {
		const { s, handle } = open("Important chapter.\n");
		s.type("");
		await settle(600);
		await settleSavesAhead();
		await refuseNext(NAMES.commitEdit, "Too large", "too_large");
		s.render(undefined);
		s.run(() => s.history.resolveBlockedWrite());
		await settle(600);
		expect(loadDraft(DOC_ID)?.markdown).toBe("");
		s.render(serverAt(ROOT, "Important chapter.\n", 1));
		await acceptAll();
		await settle();
		expect(handle.text).toBe("");
		expect(commits().at(-1)?.markdown).toBe("");
		expect(s.syncStatus).toBe("saved");
		s.unmount();
	});

	it("keeps the draft of a refused edit when a letter typed after it is taken back", async () => {
		const { s, handle } = open();
		const mine = `${FIRST}\n\n${LAST} Mine.\n`;
		s.type(mine);
		await settle(600);
		await settleSavesAhead();
		s.type(`${mine}x`);
		s.type(mine);
		await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT));
		await settle(600);
		expect(s.syncStatus).toBe("unsynced");
		expect(loadDraft(DOC_ID)?.markdown).toBe(mine);
		await untilJoined();
		await acceptAll();
		await settle();
		expect(handle.text).toBe(`${CHANGED}\n\n${LAST} Mine.\n`);
		expect(s.syncStatus).toBe("saved");
		s.unmount();
	});

	it("shows what another window saved while a save here was refused as too old", async () => {
		const theirs = `${BASE}Theirs ahead.\n`;
		const { s, handle } = open();
		await settle();
		s.type(`${BASE}x`);
		s.run(() => void s.sync.flushMarkdown());
		s.type(BASE);
		await respond(
			NAMES.updateMarkdown,
			{ updatedAt: 2_000, stale: true, headMoved: false },
			{ server: { ...serverAt(ROOT, theirs, 1), updatedAt: 2_000 } },
		);
		await settle(5_000);
		expect(outstanding()).toEqual([]);
		expect(handle.text).toBe(theirs);
		expect(s.syncStatus).toBe("saved");
		s.unmount();
	});

	it("joins against the server's text after the writer gave up a refused write", async () => {
		const { s, handle } = open("Start.\n");
		s.render({ ...serverAt(ROOT, "Start. Held.\n", 1), updatedAt: 2_000 });
		await untilJoined();
		expect(handle.text).toBe("Start. Held.\n");
		s.type("Start. Held. X.\n");
		await settle(600);
		await settleSavesAhead();
		await refuseNext(NAMES.commitEdit, "Too large", "too_large");
		s.render({ ...serverAt(ROOT, "Start.\n", 1), updatedAt: 2_500 });
		handle.text = "Start.\n";
		s.run(() => s.history.resolveBlockedWrite());
		s.type("Start. Mine.\n");
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, "Start. Theirs.\n"));
		await untilJoined();

		expect(handle.text).toBe("Start. Theirs. Mine.\n");
		s.unmount();
	});

	it.each<[string, (history: HistoryController, oldNodeId: string) => void]>([
		["an undo", (history) => history.undo()],
		["a move to the first node", (history) => history.navigateTo(ROOT)],
		["a version restore", (history, id) => history.restoreVersion(id)],
	])("joins against the saved node after %s left the other window's draft", async (_name, leave) => {
		const { s, handle } = open("Start.\n");
		const old = node("01OLDNODE0000000000000000", ROOT, "Start.\n");
		dagRows = [rootNode("Start.\n"), old];
		s.render({ ...serverAt(ROOT, "Start. Held.\n", 1), updatedAt: 2_000 });
		await untilJoined();
		expect(handle.text).toBe("Start. Held.\n");

		s.run(() => leave(s.history, old.nodeId));
		expect(handle.text).toBe("Start.\n");
		s.type("Start. Mine.\n");
		await settle(600);
		const theirs = node(THEIRS, ROOT, "Start. Theirs.\n");
		await refuseCommit(theirs);
		if (outstanding()[0]?.name === NAMES.updatePointer) {
			await respond(NAMES.updatePointer, {
				applied: false,
				currentNodeId: THEIRS,
				pointerRevision: 2,
			});
		} else {
			await refuseCommit(theirs);
		}
		await refuseCommit(theirs);
		await untilJoined();

		expect(handle.text).toBe("Start. Theirs. Mine.\n");
		s.unmount();
	});

	it("adopts the other window's head after a refused undo and a note with no typing", async () => {
		const one = "Start. One.\n";
		const first = node("01FIRSTNODE00000000000000", ROOT, one);
		const { s, handle } = open("Start.\n");
		dagRows = [rootNode("Start.\n"), first];
		s.render(serverAt(first.nodeId, one, 2));
		await untilJoined();
		s.run(() => s.history.undo());
		s.run(() => s.history.commitWriting('{"ghosts":[]}'));
		const theirs = node(THEIRS, first.nodeId, `${one}\nTheirs.\n`);
		await respond(
			NAMES.updatePointer,
			{ applied: false, currentNodeId: THEIRS, pointerRevision: 3 },
			{
				server: serverAt(THEIRS, `${one}\nTheirs.\n`, 3),
				dag: [...(dagRows ?? []), theirs],
			},
		);
		await refuseCommit(theirs, 3);
		await untilJoined();

		expect(handle.text).toBe(`${one}\nTheirs.\n`);
		expect(s.history.currentNodeId).toBe(THEIRS);
		expect(commits()).toHaveLength(1);
		s.unmount();
	});

	it("saves the joined text when the server's text arrives late", async () => {
		const { s, handle } = open("Alpha. One.\n");
		s.type("Alpha. Mine.\n");
		s.run(() => void s.sync.flushMarkdown());
		await settleSavesAhead(2_500);
		await settle(600);
		await refuseCommit(
			node(THEIRS, ROOT, "Alpha. Theirs.\n"),
			2,
			serverAt(ROOT, "Alpha. One.\n", 1),
		);
		await settle(1_500);
		expect(handle.text).toBe("Alpha. Mine.\n");
		const marker = mutationCalls.length;
		s.run(() => void s.sync.flushMarkdown());

		expect(callsSince(marker, NAMES.updateMarkdown)[0]?.args).toMatchObject({
			markdown: "Alpha. Mine.\n",
			expectedHeadNodeId: THEIRS,
		});
		s.unmount();
	});

	it.each([
		["a list item", "- a\n", "- a\n- theirs\n", "- a\n- mine\n"],
		[
			"a table row",
			"| A |\n| - |\n",
			"| A      |\n| ------ |\n| theirs |\n",
			"| A    |\n| ---- |\n| mine |\n",
		],
		["a code block", "", "```js\ntheirs();\n```\n", "```js\nmine();\n```\n"],
	])("shows the other window's text in History when both added %s", async (_name, base, theirs, mine) => {
		const { s, handle } = open(base);
		s.type(mine);
		await settle(600);
		await refuseCommit(node(THEIRS, ROOT, theirs));
		await untilJoined();

		expect(handle.text).toBe(mine);
		expect(toasts).toEqual([KEPT]);
		const joined = sentNode(1);
		expect(joined.parentNodeId).toBe(THEIRS);
		expect(s.history.nodes.map(({ nodeId }) => nodeId)).toContain(THEIRS);
		expect(s.history.materializeAt(THEIRS)).toBe(theirs);
		s.run(() => s.history.restoreVersion(THEIRS));
		expect(handle.text).toBe(theirs);
		s.unmount();
	});

	it("joins in a window that now shows only the preview", async () => {
		const handle = fakeHandle();
		let isPreview = false;
		dagRows = [rootNode(BASE)];
		const s = mountStudio(handle, { isHandleReady: () => !isPreview });
		s.render(serverAt(ROOT, BASE, 1));
		s.type(`${FIRST}\n\n${LAST} Mine.\n`);
		await settle(600);
		isPreview = true;
		await refuseCommit(node(THEIRS, ROOT, THEIR_TEXT));
		await untilJoined();

		const merged = `${CHANGED}\n\n${LAST} Mine.\n`;
		expect(s.projectedMarkdown).toBe(merged);
		expect(loadDraft(DOC_ID)?.markdown).toBe(merged);
		expect(commits().at(-1)).toMatchObject({
			markdown: merged,
			expectedHeadNodeId: THEIRS,
		});
		s.unmount();
	});
});
