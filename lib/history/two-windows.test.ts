import { getFunctionName } from "convex/server";
import { act, createElement, useCallback, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";

import type { DocNode } from "./materialize";
import type { DocumentHistory } from "./use-document-history";

type Args = Record<string, unknown>;

type ServerDoc = {
	currentNodeId: string;
	markdown: string;
	updatedAt: number;
	pointerRevision: number;
	markdownHeadNodeId: string;
	nodes: DocNode[];
};

type TestWindow = {
	send: (name: string, args: Args) => Promise<unknown>;
	seen: ServerDoc;
};

const testWindows = new Map<string, TestWindow>();
const mutations = new Map<string, (args: Args) => Promise<unknown>>();

vi.mock("convex/react", () => ({
	useMutation: (ref: never) => {
		const name = getFunctionName(ref);
		const known = mutations.get(name);
		if (known) return known;
		const send = (args: Args) => {
			const testWindow = testWindows.get(String(args.documentId));
			return testWindow ? testWindow.send(name, args) : Promise.reject();
		};
		mutations.set(name, send);
		return send;
	},
}));

vi.mock("./use-history-nodes", () => ({
	useHistoryNodes: (documentId: string) =>
		testWindows.get(documentId)?.seen.nodes,
}));

const { useDocumentHistory } = await import("./use-document-history");
const { useDocumentSync } = await import("@/lib/sync/use-document-sync");

const COMMIT = getFunctionName(api.documents.commitEdit);
const SAVE = getFunctionName(api.documents.updateMarkdown);
const MOVE = getFunctionName(api.documents.updateCurrentNodeId);
const ROOT = "00000000-0000-4000-8000-000000000000";
const STEP_MS = 100;

function randomFrom(seed: number): (from: number, to: number) => number {
	let state = seed * 7919;
	return (from, to) => {
		state = (state * 48271) % 2147483647;
		return from + Math.floor((state / 2147483647) * (to - from));
	};
}

/** What convex/documents.ts answers, reduced to the head and the text. */
function answer(
	doc: ServerDoc,
	name: string,
	args: Args,
): [ServerDoc, unknown] {
	const updatedAt = doc.updatedAt + 1;
	const pointerRevision = doc.pointerRevision + 1;
	const markdown = String(args.markdown);
	if (name === COMMIT) {
		const node = args.node as DocNode;
		const nodes = [...doc.nodes, node];
		if (doc.currentNodeId !== args.expectedHeadNodeId) {
			return [
				{ ...doc, nodes },
				{
					committed: false,
					diverged: true,
					remoteHeadNodeId: doc.currentNodeId,
					remotePointerRevision: doc.pointerRevision,
				},
			];
		}
		const headNodeId = node.nodeId;
		return [
			{
				nodes,
				markdown,
				updatedAt,
				pointerRevision,
				currentNodeId: headNodeId,
				markdownHeadNodeId: headNodeId,
			},
			{ committed: true, headNodeId, updatedAt, pointerRevision },
		];
	}
	if (name === SAVE) {
		const headMoved = doc.currentNodeId !== args.expectedHeadNodeId;
		if (headMoved || doc.updatedAt !== args.expectedUpdatedAt) {
			return [doc, { updatedAt: doc.updatedAt, stale: true, headMoved }];
		}
		return [
			{ ...doc, markdown, updatedAt, markdownHeadNodeId: doc.currentNodeId },
			{ updatedAt, stale: false, headMoved: false },
		];
	}
	if (name === MOVE) {
		throw new Error("nobody moves in history here");
	}
	return [doc, null];
}

function createHandle() {
	const handle: EditorHandle & { text: string; caret: number } = {
		text: "",
		caret: 0,
		seed(markdown: string) {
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
		isFocused: () => true,
		getRootElement: () => null,
		runFormat() {},
	};
	return handle;
}

function openWindows(
	base: string,
	random: (from: number, to: number) => number,
) {
	let doc: ServerDoc = {
		currentNodeId: ROOT,
		markdown: base,
		updatedAt: 1_000,
		pointerRevision: 1,
		markdownHeadNodeId: ROOT,
		nodes: [{ nodeId: ROOT, parentNodeId: null, patch: "", snapshot: base }],
	};
	const listeners: Array<(next: ServerDoc) => void> = [];

	function open(name: string) {
		const handle = createHandle();
		const container = document.createElement("div");
		const root = createRoot(container);
		const lag = { up: random(0, 900), down: random(0, 600) };
		// SAFETY: a branded string that the mocked client only uses as a key.
		const documentId = name as Id<"documents">;
		let report: () => void = () => {};
		let status = "";

		function Host({ server }: { server: ServerDoc }) {
			const historyRef = useRef<DocumentHistory | null>(null);
			const getEditorHandle = useCallback(() => handle, []);
			const sync = useDocumentSync({
				documentId,
				getEditorHandle,
				serverMarkdown: server.markdown,
				serverUpdatedAt: server.updatedAt,
				enabled: true,
				getCurrentHeadNodeId: useCallback(
					() => historyRef.current?.getHeadNodeId() ?? null,
					[],
				),
				getDraftLineage: useCallback(
					() => historyRef.current?.getDraftLineage() ?? null,
					[],
				),
				getHasPendingDraft: useCallback(
					() => historyRef.current?.hasPendingDraft() ?? false,
					[],
				),
				getIsCommitted: useCallback(
					(markdown: string) =>
						historyRef.current?.isCommitted(markdown) ?? false,
					[],
				),
				reconcileRemote: useCallback(
					() => historyRef.current?.reconcileRemote() ?? false,
					[],
				),
			});
			const history = useDocumentHistory({
				documentId,
				getEditorHandle,
				serverCurrentNodeId: server.currentNodeId,
				serverMarkdown: server.markdown,
				serverUpdatedAt: server.updatedAt,
				serverPointerRevision: server.pointerRevision,
				serverMarkdownHeadNodeId: server.markdownHeadNodeId,
				getBaselineUpdatedAt: sync.getBaselineUpdatedAt,
				recoveryReady: sync.recoveryReady,
				getRecoveredDraft: sync.getRecoveredDraft,
				getKeptDrafts: sync.getKeptDrafts,
				enabled: true,
				origin: name,
				onProjection: (projection) => {
					const { markdown, projectionId = crypto.randomUUID() } = projection;
					if (projection.serverMarkdown !== undefined) {
						sync.acceptRemoteProjection(
							projection.serverMarkdown,
							projection.serverUpdatedAt,
						);
					}
					if (projection.source === "server") {
						sync.acceptRemoteProjection(
							markdown,
							projection.serverUpdatedAt,
							projection.resolvedProjectionId,
						);
						return;
					}
					sync.markLocalProjectionPending(
						markdown,
						projectionId,
						projection.kind ?? "draft",
					);
				},
				onProjectionSettled: sync.settleLocalProjection,
				getPendingProjectionId: sync.getPendingProjectionId,
				getIsBackedUp: sync.getIsBackedUp,
			});
			historyRef.current = history;
			status = sync.syncStatus;
			report = () => {
				sync.handleEditorChange();
				history.recordChange();
			};
			const isHeadKnown = history.currentNodeId !== null;
			const { flushSync } = sync;
			useEffect(() => {
				if (isHeadKnown) void flushSync();
			}, [isHeadKnown, flushSync]);
			return null;
		}

		function show(next: ServerDoc) {
			testWindow.seen = next;
			root.render(createElement(Host, { server: next }));
		}

		const testWindow: TestWindow = {
			seen: doc,
			send: (mutation, args) => {
				const { promise, resolve } = Promise.withResolvers<unknown>();
				setTimeout(() => {
					const [next, result] = answer(doc, mutation, args);
					if (next !== doc) {
						doc = next;
						for (const listener of listeners) listener(next);
					}
					setTimeout(() => resolve(result), lag.down);
				}, lag.up);
				return promise;
			},
		};
		testWindows.set(name, testWindow);
		listeners.push((next) => setTimeout(() => show(next), lag.down));
		act(() => show(doc));

		return {
			handle,
			get status() {
				return status;
			},
			type(text: string) {
				handle.text =
					handle.text.slice(0, handle.caret) +
					text +
					handle.text.slice(handle.caret);
				handle.caret += text.length;
				report();
			},
			close() {
				act(() => root.unmount());
			},
		};
	}

	return {
		windows: [open("window-a"), open("window-b")],
		get markdown() {
			return doc.markdown;
		},
	};
}

/** The end of a paragraph, where a writer clicks before typing on. */
function paragraphEnd(
	text: string,
	random: (from: number, to: number) => number,
) {
	const ends = [...text.matchAll(/[^\n](?=\n|$)/g)].map(
		({ index }) => index + 1,
	);
	return ends[random(0, ends.length)] ?? 0;
}

beforeEach(() => {
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
	vi.useFakeTimers();
	const store = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		get length() {
			return store.size;
		},
		clear: () => store.clear(),
		getItem: (key: string) => store.get(key) ?? null,
		key: (index: number) => [...store.keys()][index] ?? null,
		removeItem: (key: string) => store.delete(key),
		setItem: (key: string, value: string) => store.set(key, value),
	});
});

afterEach(() => {
	testWindows.clear();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const SEEDS = [...Array.from({ length: 24 }, (_, index) => index + 1), 345];

it.each(
	SEEDS,
)("two windows typed in at the same time lose no word (seed %i)", async (seed) => {
	const random = randomFrom(seed);
	const base = seed % 3 === 0 ? "" : "Intro.\n\nMiddle.\n\nEnd.\n";
	const session = openWindows(base, random);
	const typed: string[] = [];
	const wait = async (ms: number) => {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(ms);
		});
	};
	await wait(STEP_MS);

	const writers = session.windows.map((testWindow, index) => ({
		testWindow,
		mark: index === 0 ? "a" : "b",
		nextAt: random(0, 1_500),
		rest: "",
	}));
	for (let now = 0; now < 9_000; now += STEP_MS) {
		for (const writer of writers) {
			if (now < writer.nextAt) continue;
			const { handle } = writer.testWindow;
			if (writer.rest !== "") {
				const { rest } = writer;
				act(() => writer.testWindow.type(rest));
				writer.rest = "";
				writer.nextAt =
					now + (random(0, 5) === 0 ? random(600, 3_500) : random(50, 400));
				continue;
			}
			const isInWord = /^\w/.test(handle.text.slice(handle.caret));
			if (isInWord || random(0, 6) === 0 || typed.length < 2) {
				handle.caret = paragraphEnd(handle.text, random);
			}
			const word = `${writer.mark}${typed.length}x`;
			typed.push(word);
			act(() => writer.testWindow.type(` ${word.slice(0, 2)}`));
			writer.rest = word.slice(2);
			writer.nextAt = now + (random(0, 4) === 0 ? random(500, 900) : 0);
		}
		await wait(STEP_MS);
	}
	for (const { rest, testWindow } of writers) {
		if (rest !== "") act(() => testWindow.type(rest));
	}
	for (let quiet = 0; quiet < 20; quiet++) await wait(1_000);

	const [a, b] = session.windows;
	for (const text of [session.markdown, a?.handle.text, b?.handle.text]) {
		const words: string[] = text?.match(/\w+/g) ?? [];
		expect(typed.filter((word) => !words.includes(word))).toEqual([]);
		expect(words.filter((word) => /\d/.test(word))).toHaveLength(typed.length);
	}
	expect(session.windows.map(({ status }) => status)).toEqual([
		"saved",
		"saved",
	]);
	for (const testWindow of session.windows) testWindow.close();
});
