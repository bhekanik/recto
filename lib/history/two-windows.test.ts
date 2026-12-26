import { getCM, Vim } from "@replit/codemirror-vim";
import { getFunctionName } from "convex/server";
import {
	act,
	createElement,
	createRef,
	useCallback,
	useEffect,
	useRef,
} from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/convex/_generated/api";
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

import { normalizeMarkdown } from "@/lib/markdown";
import { type DocNode, indexNodes, materialize } from "./materialize";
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
const ACKNOWLEDGE = "ai/runs:acknowledge";
const acknowledge = async () => ({ acknowledged: true });
const mutations = new Map<string, (args: Args) => Promise<unknown>>();

const askAssist = vi.fn(
	async (_: Args): Promise<Args> => ({ assessment: "", findings: [] }),
);

vi.mock("convex/react", () => ({
	useAction: () => askAssist,
	useConvex: () => ({ query: async () => null }),
	useMutation: (ref: never) => {
		const name = getFunctionName(ref);
		if (name === ACKNOWLEDGE) return acknowledge;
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

const { useLab } = await import("@/lib/writing/use-lab");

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

type Surface = {
	handle: EditorHandle;
	type: (text: string) => void;
	close: () => void;
};

type OpenSurface = (onChange: () => void) => Surface;

function openRich(onChange: () => void): Surface {
	const ref = createRef<MilkdownEditorHandle>();
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	act(() => root.render(createElement(MilkdownEditor, { ref, onChange })));
	const getHandle = () => {
		if (!ref.current) throw new Error("the Rich editor is not ready");
		return ref.current;
	};
	return {
		get handle() {
			return getHandle();
		},
		type(text) {
			const view = getHandle().getPmView();
			if (!view) throw new Error("the Rich editor is not ready");
			for (const key of text) {
				const enter = new KeyboardEvent("keydown", { key: "Enter" });
				if (key !== "\n") view.dispatch(view.state.tr.insertText(key));
				else view.someProp("handleKeyDown", (press) => press(view, enter));
			}
		},
		close: () => act(() => root.unmount()),
	};
}

function openCode(vimEnabled: boolean): OpenSurface {
	return (onChange) => {
		const ref = createRef<CodeMirrorEditorHandle>();
		const root = createRoot(
			document.body.appendChild(document.createElement("div")),
		);
		act(() =>
			root.render(
				createElement(CodeMirrorEditor, { ref, vimEnabled, onChange }),
			),
		);
		const getHandle = () => {
			if (!ref.current) throw new Error("the code editor is not ready");
			return ref.current;
		};
		return {
			get handle() {
				return getHandle();
			},
			type(text) {
				const view = getHandle().getCmView();
				if (!view) throw new Error("the code editor is not ready");
				const cm = getCM(view);
				if (cm && !cm.state.vim?.insertMode) Vim.handleKey(cm, "i", "");
				view.dispatch(view.state.replaceSelection(text.replace(/\n/g, "\n\n")));
			},
			close: () => act(() => root.unmount()),
		};
	};
}

function openText(onChange: () => void) {
	const handle = createHandle();
	return {
		handle,
		type(text: string) {
			handle.text =
				handle.text.slice(0, handle.caret) +
				text +
				handle.text.slice(handle.caret);
			handle.caret += text.length;
			onChange();
		},
		close() {},
	};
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

function openWindows<Opened extends Surface>(
	base: string,
	random: (from: number, to: number) => number,
	openSurface: (onChange: () => void) => Opened,
	names = ["window-a", "window-b"],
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
		const surface = openSurface(() => act(() => report()));
		const container = document.createElement("div");
		const root = createRoot(container);
		const lag = { up: random(0, 900), down: random(0, 600) };
		// SAFETY: a branded string that the mocked client only uses as a key.
		const documentId = name as Id<"documents">;
		let report: () => void = () => {};
		let status = "";
		let opened: DocumentHistory | null = null;
		let save: () => Promise<unknown> = async () => {};

		function Host({ server }: { server: ServerDoc }) {
			const historyRef = useRef<DocumentHistory | null>(null);
			const getEditorHandle = useCallback(() => surface.handle, []);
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
			opened = history;
			save = sync.flushSync;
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
			surface,
			get status() {
				return status;
			},
			save: () => save(),
			get history() {
				if (!opened) throw new Error("no history yet");
				return opened;
			},
			close() {
				act(() => root.unmount());
				surface.close();
			},
		};
	}

	return {
		windows: names.map(open),
		get markdown() {
			return doc.markdown;
		},
		/** What a writer can read: the page, and every version in History. */
		get readable() {
			const nodes = indexNodes(doc.nodes);
			return [
				doc.markdown,
				...doc.nodes.map(({ nodeId }) => materialize(nodeId, nodes)),
			];
		},
	};
}

type Random = (from: number, to: number) => number;

const pick = <Item>(items: Item[], random: Random): Item | undefined =>
	items[random(0, items.length)];

const BLOCKS = [
	(word: string) => word,
	(word: string) => `${word}&#x20;`,
	(word: string) => `# ${word}`,
	(word: string) => `- ${word}`,
	(word: string) => `1. ${word}`,
	(word: string) => `- [ ] ${word}`,
	(word: string) => `> ${word}`,
	(word: string) => `\`\`\`js\n${word}\n\`\`\``,
	(word: string) => `| ${word} | B |\n| - | - |\n| 1 | 2 |`,
];

/** The page after a writer adds `word` to a line, or as a new line or block. */
function write(page: string, word: string, random: Random): string {
	const kind = random(0, 10);
	const blocks = page.trimEnd() === "" ? [] : page.trimEnd().split("\n\n");
	if (blocks.length === 0 || kind < 3) {
		const block = pick(BLOCKS, random)?.(word) ?? word;
		return blocks
			.toSpliced(random(0, blocks.length + 1), 0, block)
			.join("\n\n");
	}
	const lines = page.trimEnd().split("\n");
	const at = random(0, lines.length);
	const line = lines[at] ?? "";
	const isRow = line.startsWith("|");
	const isSyntax = line === "" || /^(```|\| [-:])/.test(line);
	if (isRow && !/^\| [-:]/.test(lines[at + 1] ?? "")) {
		lines.splice(at + 1, 0, `| ${word} | 3 |`);
	} else if (/^(-|\d+\.) /.test(line) && kind < 7) {
		lines.splice(at + 1, 0, line.startsWith("-") ? `- ${word}` : `2. ${word}`);
	} else if (!isRow && !isSyntax) {
		const gap = /^\p{Script=Han}/u.test(word) ? "" : " ";
		const end = kind === 9 && !page.includes("```") ? "&#x20;" : "";
		lines[at] = `${line.replace(/&#x20;$/, "")}${gap}${word}${end}`;
	} else {
		return `${page}\n${word}\n`;
	}
	return lines.join("\n");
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
	document.body.replaceChildren();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

async function wait(ms: number): Promise<void> {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

const SEEDS = Array.from({ length: 16 }, (_, index) => index + 1);
const PAGE =
	"Intro.\n\n- one\n- two\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nrun();\n```\n\nEnd.\n";

describe.each([
	{ count: 2, names: ["window-a", "window-b"] },
	{ count: 3, names: ["window-a", "window-b", "window-c"] },
])("$count windows typed in at the same time", ({ names }) => {
	it.each(
		SEEDS,
	)("keep every text on the page or in History (seed %i)", async (seed) => {
		const random = randomFrom(seed);
		const base = seed % 3 === 0 ? "" : normalizeMarkdown(PAGE);
		const session = openWindows(base, random, openText, names);
		await wait(STEP_MS);
		const typed: string[] = [];
		const writers = session.windows.map(({ surface }, index) => ({
			surface,
			mark: "abc"[index],
			nextAt: random(0, 1_500),
			begun: "",
		}));
		const type = (writer: (typeof writers)[number]) => {
			const { handle } = writer.surface;
			const { begun } = writer;
			writer.begun = "";
			if (begun !== "") {
				const rest = new RegExp(`${begun}(?!\\w)`);
				if (!rest.test(handle.text)) return;
				typed.splice(typed.indexOf(begun), 1, `${begun}x`);
				handle.text = normalizeMarkdown(handle.text.replace(rest, `${begun}x`));
			} else {
				const id = `${writer.mark}${typed.length}`;
				const word =
					pick([id, `${id}x`, `${id}x👩‍💻`, `日本${id}x語。`], random) ?? id;
				if (word === id) writer.begun = id;
				typed.push(word);
				handle.text = normalizeMarkdown(write(handle.text, word, random));
			}
			writer.surface.type("");
		};
		for (let now = 0; now < 9_000; now += STEP_MS) {
			for (const writer of writers) {
				if (now < writer.nextAt) continue;
				type(writer);
				const isPause = random(0, 5) === 0;
				writer.nextAt = now + (isPause ? random(600, 3_500) : random(50, 700));
			}
			await wait(STEP_MS);
		}
		const isSettled = () =>
			session.windows.every(
				({ status, surface }) =>
					status === "saved" && surface.handle.text === session.markdown,
			);
		for (let quiet = 0; quiet < 60 && !isSettled(); quiet++) {
			await wait(1_000);
		}

		const { markdown, readable } = session;
		expect(
			typed.filter((word) => !readable.some((text) => text.includes(word))),
		).toEqual([]);
		expect(readable.every((text) => text.isWellFormed())).toBe(true);
		expect(readable.map(normalizeMarkdown)).toEqual(readable);
		expect(session.windows.map(({ surface }) => surface.handle.text)).toEqual(
			names.map(() => markdown),
		);
		expect(session.windows.map(({ status }) => status)).toEqual(
			names.map(() => "saved"),
		);
		for (const testWindow of session.windows) testWindow.close();
	});
});

describe.each([
	{ mode: "Rich", openSurface: openRich },
	{ mode: "Raw", openSurface: openCode(false) },
	{ mode: "Vim", openSurface: openCode(true) },
])("a $mode window goes on typing after the other window's words arrive", ({
	openSurface,
}) => {
	const lagged = (_from: number, to: number) => (to === 900 ? 300 : 50);

	async function open(base: string) {
		const session = openWindows(base, lagged, openSurface);
		await wait(1_000);
		const [other, own] = session.windows;
		if (!other || !own) throw new Error("two windows did not open");
		const at = (testWindow: typeof own, before: string) => {
			const { handle } = testWindow.surface;
			const markdown = handle.getCanonicalMarkdown();
			const offset = markdown.indexOf(before) + before.length;
			act(() => handle.importMarkdownCaret?.(markdown, offset));
		};
		const finish = async () => {
			for (let quiet = 0; quiet < 8; quiet++) await wait(1_000);
			const texts = session.windows.map(({ surface }) =>
				surface.handle.getCanonicalMarkdown(),
			);
			for (const testWindow of session.windows) testWindow.close();
			return { saved: session.markdown, texts };
		};
		return { other: other.surface, own: own.surface, at, finish, session };
	}

	it.each([
		1, 2, 3, 4,
	])("no word is lost or joined to the next (seed %i)", async (seed) => {
		const random = randomFrom(seed);
		const base = seed % 2 === 0 ? "" : "Intro.\n\nMiddle.\n\nEnd.\n";
		const session = openWindows(base, random, openSurface);
		await wait(1_000);
		const typed: string[] = [];
		const started = new Set<number>();
		const nextAt = [0, random(0, 1_500)];
		for (let now = 0; now < 12_000; now += STEP_MS) {
			for (const [index, { surface }] of session.windows.entries()) {
				if (now < (nextAt[index] ?? 0)) continue;
				const word = `${index === 0 ? "a" : "b"}${typed.length}x`;
				typed.push(word);
				const start = started.has(index) ? "" : " ";
				started.add(index);
				const end = random(0, 6) === 0 ? "\n" : " ";
				act(() => surface.type(`${start}${word}${end}`));
				nextAt[index] =
					now + (random(0, 4) === 0 ? random(2_000, 5_000) : random(50, 400));
			}
			await wait(STEP_MS);
		}
		for (let quiet = 0; quiet < 12; quiet++) await wait(1_000);
		const texts = session.windows.map(({ surface }) =>
			surface.handle.getCanonicalMarkdown(),
		);
		for (const testWindow of session.windows) testWindow.close();
		const { markdown, readable } = session;
		const words = readable.flatMap((text) => text.match(/\b[ab]\d+x\b/g) ?? []);
		expect(new Set(words)).toEqual(new Set(typed));
		expect(
			markdown.match(/\b[ab]\d\w*/g)?.filter((word) => !typed.includes(word)),
		).toEqual([]);
		const order = (text: string) => text.match(/\b[ab]\d+x\b/g);
		expect(texts.map(order)).toEqual([order(markdown), order(markdown)]);
		expect(normalizeMarkdown(markdown)).toBe(markdown);
	});

	const JOINS = [
		{
			name: "a space at the end",
			base: "",
			theirs: "Start",
			first: "morning0 ",
			next: "light1 ",
			result: "Start\n\nmorning0 light1\n",
		},
		{
			name: "a new paragraph",
			base: "",
			theirs: "Start",
			first: "morning0\n",
			next: "light1",
			result: "Start\n\nmorning0\n\nlight1\n",
		},
		{
			name: "a space in a sentence",
			base: "One three.\n\nLast.\n",
			theirs: " Start",
			after: "One",
			first: " two ",
			next: "and",
			result: "One two and three.\n\nLast. Start\n",
		},
		{
			name: "a new paragraph before the other window's",
			base: "One.\n",
			theirs: "\nStart",
			after: "One.",
			first: " Two.\n",
			next: "light1",
			result: "One. Two.\n\nlight1\n\nStart\n",
		},
	];

	it.each(JOINS)("$name", async ({
		base,
		theirs,
		after,
		first,
		next,
		result,
	}) => {
		const { other, own, at, finish, session } = await open(base);
		const [otherWindow, ownWindow] = session.windows;
		if (otherWindow) at(otherWindow, base.trimEnd());
		if (after && ownWindow) at(ownWindow, after);
		act(() => other.type(theirs));
		await wait(200);
		act(() => own.type(first));
		for (let quiet = 0; quiet < 5; quiet++) await wait(1_000);
		expect(own.handle.getCanonicalMarkdown()).toContain("Start");
		act(() => own.type(next));
		expect(await finish()).toEqual({ saved: result, texts: [result, result] });
	});

	it("keeps the space of a window whose words were saved before", async () => {
		const { other, own, at, finish, session } = await open("One.\n\nLast.\n");
		const [otherWindow, ownWindow] = session.windows;
		if (otherWindow) at(otherWindow, "One.");
		if (ownWindow) at(ownWindow, "Last.");
		act(() => own.type(" morning0 "));
		await wait(3_000);
		act(() => other.type(" Start"));
		for (let quiet = 0; quiet < 5; quiet++) await wait(1_000);
		expect(own.handle.getCanonicalMarkdown()).toContain("Start");
		act(() => own.type("light1"));
		const result = "One. Start\n\nLast. morning0 light1\n";
		expect(await finish()).toEqual({ saved: result, texts: [result, result] });
	});
});

describe("Assist reads a draft that two windows have open", () => {
	const lagged = (_from: number, to: number) => (to === 900 ? 300 : 50);
	type OpenedWindow = ReturnType<typeof openWindows>["windows"][number];

	function openLab({ surface, history }: OpenedWindow) {
		const lab: { current: ReturnType<typeof useLab> | null } = {
			current: null,
		};
		const args = {
			registry: { getPrimaryHandle: () => surface.handle },
			activeDocId: "document",
			activePaneId: "pane",
			activeMode: "raw",
			enabled: true,
			headNodeId: null,
			getController: () => history,
			alternatives: { keep: async () => {}, targets: null },
		} as unknown as Parameters<typeof useLab>[0];
		const Harness = () => {
			lab.current = useLab(args);
			return null;
		};
		const root = createRoot(document.createElement("div"));
		act(() => root.render(createElement(Harness)));
		if (!lab.current) throw new Error("no Lab");
		return lab.current;
	}

	async function settle({ windows }: ReturnType<typeof openWindows>) {
		for (let quiet = 0; quiet < 12; quiet++) await wait(1_000);
		return windows.map(({ surface }) => surface.handle.getCanonicalMarkdown());
	}

	beforeEach(() => askAssist.mockClear());

	it("does not save the words the other window is still typing", async () => {
		const session = openWindows("One.\n", lagged, openText);
		await wait(1_000);
		const [own, other] = session.windows;
		if (!own || !other) throw new Error("two windows did not open");
		const write = (text: string) => {
			(other.surface.handle as ReturnType<typeof createHandle>).text = text;
			other.surface.type("");
		};
		write("One. Draft\n");
		void other.save();
		for (let i = 0; i < 40 && own.history.getHeldText() === null; i++)
			await wait(STEP_MS);
		expect(own.history.getHeldText()).toBe("One. Draft\n");
		const nodes = session.readable.length;
		void openLab(own).startReview("clarity");
		await wait(STEP_MS);
		expect(own.history.getHeldText()).toBe("One. Draft\n");
		expect(session.readable).toHaveLength(nodes);
		write("One. Final.\n");
		const texts = await settle(session);
		expect([session.markdown, ...texts]).toEqual(
			Array(3).fill("One. Final.\n"),
		);
	});

	it("does not write over the other window's edit with a tidy form", async () => {
		const base = "A *first* pillar.\n\n```\n&#x20;\n```\n";
		const session = openWindows(base, lagged, openCode(false));
		await wait(1_000);
		const [own, other] = session.windows;
		if (!own || !other) throw new Error("two windows did not open");
		const nodes = session.readable.length;
		const markdown = other.surface.handle.getCanonicalMarkdown();
		const at = markdown.indexOf("first") + "first".length;
		act(() => other.surface.handle.importMarkdownCaret?.(markdown, at));
		act(() => other.surface.type("second"));
		act(() => other.history.flush());
		await wait(200);
		void openLab(own).startReview("clarity");
		const texts = await settle(session);
		expect(askAssist).toHaveBeenCalledOnce();
		expect(session.markdown).toContain("firstsecond");
		expect(texts.every((text) => text.includes("firstsecond"))).toBe(true);
		expect(session.readable).toHaveLength(nodes + 1);
	});
});
