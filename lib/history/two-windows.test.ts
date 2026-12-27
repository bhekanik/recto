import { getCM, Vim } from "@replit/codemirror-vim";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import {
	act,
	createElement,
	createRef,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { EDIT_FIRST } from "@/lib/ai/held-text";
import { sha256Text } from "@/lib/ai/request-owner";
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
import type { Mode } from "@/lib/modes/types";
import type { Issue } from "@/lib/proofing/types";
import { toast } from "@/lib/ui/toast";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import { adding } from "@/lib/writing/edits";
import { emptyWritingState } from "@/lib/writing/state";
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
const mutations = new Map<string, (args: Args) => Promise<unknown>>();
const askAi = vi.hoisted(() => {
	vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://recto.test");
	return vi.fn<(args: Record<string, unknown>) => Promise<unknown>>();
});

vi.mock("@clerk/nextjs", () => {
	const auth = { getToken: async () => "token" };
	return { useAuth: () => auth };
});
vi.mock("@/lib/ui/toast", () => ({ toast: vi.fn() }));
vi.mock("convex/react", () => ({
	useAction: () => askAi,
	useConvex: () => CONVEX,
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
const { useAlternatives } = await import("@/lib/writing/use-alternatives");
const { useAiFeatures } = await import("@/lib/studio/use-ai-features");
const CONVEX = { query: async () => null };
const ACKNOWLEDGE = getFunctionName(api.ai.runs.acknowledge);
const acknowledge = async () => ({ acknowledged: true });

const COMMIT = getFunctionName(api.documents.commitEdit);
const SAVE = getFunctionName(api.documents.updateMarkdown);
const MOVE = getFunctionName(api.documents.updateCurrentNodeId);
const ROOT = "00000000-0000-4000-8000-000000000000";
const STEP_MS = 100;
/** Hashes and response bodies arrive in real turns, which a fake clock skips. */
const realTurn = setImmediate;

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
	useTools: (
		documentId: Id<"documents">,
		history: DocumentHistory,
		projectionGeneration: string,
	) => void = () => {},
	saved = base,
	writing?: string,
) {
	const root = { nodeId: ROOT, parentNodeId: null, patch: "", snapshot: base };
	let doc: ServerDoc = {
		currentNodeId: ROOT,
		markdown: saved,
		updatedAt: 1_000,
		pointerRevision: 1,
		markdownHeadNodeId: ROOT,
		nodes: [writing ? { ...root, writing } : root],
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

		function Host({ server }: { server: ServerDoc }) {
			const historyRef = useRef<DocumentHistory | null>(null);
			const [projections, setProjections] = useState(0);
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
					setProjections((count) => count + 1);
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
			useTools(documentId, history, `${name}:${projections}`);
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
			close() {
				act(() => root.unmount());
				surface.close();
			},
		};
	}

	return {
		windows: names.map(open),
		get doc() {
			return doc;
		},
		/** A write by a device that is not one of these windows. */
		writeElsewhere(name: string, args: Args) {
			[doc] = answer(doc, name, {
				expectedHeadNodeId: doc.currentNodeId,
				expectedUpdatedAt: doc.updatedAt,
				...args,
			});
			for (const listener of listeners) listener(doc);
		},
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

describe("Assist while the screen shows words that another device saved", () => {
	const BASE = "Start here.\n";
	const THEIRS = "Start here. Their words.\n";
	const CHANGED = "document_changed";

	type Tools = {
		alternatives: ReturnType<typeof useAlternatives>;
		lab: ReturnType<typeof useLab>;
		ai: ReturnType<typeof useAiFeatures>;
	};
	type ToolsRef = { current: Tools | null };
	type HistoryRef = { current: DocumentHistory | null };

	type Editor = {
		mode?: Mode;
		openSurface?: OpenSurface;
		writing?: string;
	};
	const openPlain: OpenSurface = (onChange) => {
		const surface = openText(onChange);
		Object.assign(surface.handle, {
			getMarkdownSelection: () => ({ from: 0, to: 5 }),
			checks: { rangeIn: () => ({ from: 0, to: 5 }) },
			exportCaret: () => ({ offset: 0, anchor: 0, head: 5 }),
		});
		return surface;
	};

	async function open(
		saved = BASE,
		base = BASE,
		{ mode = "raw", openSurface = openPlain, writing }: Editor = {},
	) {
		const tools: ToolsRef = { current: null };
		const controller: HistoryRef = { current: null };
		const registry = new DocumentModelRegistry();
		const session = openWindows(
			base,
			() => 50,
			(onChange) => {
				const surface = openSurface(onChange);
				vi.spyOn(registry, "getPrimaryHandle").mockImplementation(
					() => surface.handle,
				);
				return surface;
			},
			["window-a"],
			(documentId, history, projectionGeneration) => {
				controller.current = history;
				const shared = {
					registry,
					activeDocId: documentId,
					activePaneId: "pane",
					activeMode: mode,
					getController: () => controller.current,
				};
				const alternatives = useAlternatives(shared);
				const lab = useLab({
					...shared,
					enabled: true,
					projectionGeneration,
					alternatives,
				});
				const ai = useAiFeatures({
					...shared,
					// SAFETY: the hook reads only the id of the active pane.
					workspace: { activePaneId: "pane" } as Parameters<
						typeof useAiFeatures
					>[0]["workspace"],
					effectiveAiEnabled: true,
					aiTransformMode: "pending",
					getActiveMarkdown: () =>
						registry
							.getPrimaryHandle(documentId, "pane")
							?.getCanonicalMarkdown() ?? "",
					setPaneDocument: () => {},
				});
				tools.current = { alternatives, lab, ai };
			},
			saved,
			writing,
		);
		await wait(1_000);
		const own = session.windows[0];
		if (!own) throw new Error("the window did not open");
		const { handle } = own.surface;

		/** Answers as convex/ai does: only for the text and head it holds now. */
		const answerWith = (reply: unknown, during: () => void = () => {}) => {
			askAi.mockReset();
			askAi.mockImplementation(async ({ sourceNodeId, sourceHash }) => {
				const isCurrent = async () =>
					sourceNodeId === session.doc.currentNodeId &&
					sourceHash === (await sha256Text(String(session.doc.markdown)));
				if (!(await isCurrent())) throw new ConvexError({ code: CHANGED });
				during();
				await new Promise((resolve) => setTimeout(resolve, 500));
				if (!(await isCurrent())) throw new ConvexError({ code: CHANGED });
				return reply;
			});
		};
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			try {
				return new Response(String(await askAi(JSON.parse(String(init.body)))));
			} catch {
				return Response.json({ code: CHANGED }, { status: 409 });
			}
		});
		const get = () => {
			if (!tools.current) throw new Error("the tools are not mounted");
			return tools.current;
		};
		const run = async (pass: () => unknown) => {
			vi.mocked(toast).mockClear();
			act(() => void pass());
			for (let turn = 0; turn < 30; turn++) {
				await wait(100);
				await act(async () => {
					await sha256Text("");
					await new Promise((resolve) => realTurn(resolve));
				});
			}
		};
		const saveElsewhere = async (markdown: string) => {
			session.writeElsewhere(SAVE, { markdown });
			await wait(1_000);
		};
		return { session, own, handle, get, run, answerWith, saveElsewhere };
	}
	type Opened = Awaited<ReturnType<typeof open>>;

	// SAFETY: the Lab reads only these fields of an issue.
	const issue = { id: "x", text: "Start", message: "Vague." } as Issue;
	const REVIEW = { assessment: "", findings: [], opening: null, openings: [] };
	const PASSES = {
		shorten: {
			reply: { cuts: [], dropped: 0 },
			start: ({ get }: Opened) => get().lab.trim(20),
		},
		review: {
			reply: { ...REVIEW, assessment: "Good.", dropped: 0 },
			start: ({ get }: Opened) => get().lab.startReview("tone"),
		},
		wordings: {
			reply: { alternatives: ["Begin"] },
			start: ({ get }: Opened) => get().lab.suggest({ from: 0, to: 5 }, "word"),
		},
		"a rewrite of a marked word": {
			reply: { rewrites: ["Begin here."] },
			start: ({ get }: Opened) =>
				get().lab.rewriteIssue(issue, { isQuiet: false }),
		},
		"a rewrite from the menu": {
			reply: "Begin",
			start: ({ get }: Opened) => {
				get().ai.summonAiTransform();
				setTimeout(() => {
					const snapshot = get().ai.aiPopover.selection;
					if (!snapshot) return;
					get().ai.runAiTransform({
						instruction: "Tighten.",
						instructionLabel: "tighten",
						snapshot,
					});
				}, 100);
			},
		},
		"the draft review": {
			reply: { commentsPlaced: 0, branchId: null },
			start: ({ get }: Opened) => get().ai.aiReview.run(),
		},
	};
	type Pass = keyof typeof PASSES;
	// SAFETY: the keys of a constant object.
	const ALL = Object.keys(PASSES) as Pass[];
	const STORES: Pass[] = [
		"wordings",
		"a rewrite from the menu",
		"the draft review",
	];

	it.each(
		ALL,
	)("%s makes no step of them, and they stay gone when the other device deletes them", async (name) => {
		const opened = await open();
		const { session, own, handle, run, answerWith, saveElsewhere } = opened;
		await saveElsewhere(THEIRS);
		expect(handle.getCanonicalMarkdown()).toBe(THEIRS);
		answerWith(PASSES[name].reply);
		await run(() => PASSES[name].start(opened));
		expect(session.doc.nodes).toHaveLength(1);

		await saveElsewhere(BASE);
		await wait(5_000);
		expect(handle.getCanonicalMarkdown()).toBe(BASE);
		expect(session.doc.markdown).toBe(BASE);
		expect(session.doc.nodes).toHaveLength(1);
		own.close();
	});

	it.each(["shorten", "review"] as const)("%s reads them", async (name) => {
		const opened = await open();
		await opened.saveElsewhere(THEIRS);
		opened.answerWith(PASSES[name].reply);
		await opened.run(() => PASSES[name].start(opened));
		expect(askAi).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				sourceNodeId: ROOT,
				sourceHash: await sha256Text(THEIRS),
			}),
		);
		expect(toast).not.toHaveBeenCalledWith(expect.anything(), "error");
		opened.own.close();
	});

	it.each(
		STORES,
	)("%s asks for one edit, sends nothing, and works after it", async (name) => {
		const opened = await open();
		const { session, own, handle, run, answerWith, saveElsewhere } = opened;
		await saveElsewhere(THEIRS);
		answerWith(PASSES[name].reply);
		await run(() => PASSES[name].start(opened));
		expect(askAi).not.toHaveBeenCalled();
		expect(vi.mocked(toast).mock.calls.map(([said]) => said)).toEqual([
			EDIT_FIRST,
		]);

		handle.importCaret({ offset: 0, anchor: 0, head: THEIRS.length - 1 });
		act(() => own.surface.type(" Mine."));
		await wait(5_000);
		await run(() => PASSES[name].start(opened));
		expect(askAi).toHaveBeenCalledTimes(1);
		expect(session.readable).toContain("Start here. Their words. Mine.\n");
		own.close();
	});

	it("shows the cuts for words that were there when the draft was opened, and stores them only with the writer's cut", async () => {
		const opened = await open(THEIRS);
		const { session, own, handle, get, run, answerWith } = opened;
		expect(handle.getCanonicalMarkdown()).toBe(THEIRS);
		const cut = { from: 11, to: 24, reason: "", kind: "sentence" };
		answerWith({ cuts: [cut], dropped: 0 });
		await run(() => PASSES.shorten.start(opened));
		expect(get().lab.proposal?.cuts).toHaveLength(1);
		expect(session.doc.nodes).toHaveLength(1);

		await run(() => get().lab.makeCuts());
		expect(handle.getCanonicalMarkdown()).toBe(BASE);
		expect(session.readable).toEqual([BASE, BASE, THEIRS, BASE]);
		own.close();
	});

	describe("a wording that the writer only looks at", () => {
		const BEGIN = "Begin here. Their words.\n";

		async function preview() {
			const ids = ["group", "start", "begin"];
			const writing = adding(
				emptyWritingState(),
				"Begin",
				"human",
				"word",
				0,
				5,
				BASE,
				() => ids.shift() ?? crypto.randomUUID(),
			);
			const opened = await open(THEIRS, BASE, {
				writing: JSON.stringify(writing),
			});
			const { get, handle } = opened;
			const [group] = get().alternatives.writing().alternatives;
			const begin = group?.candidates.find(({ text }) => text === "Begin");
			if (!group || !begin) throw new Error("the wording is not there");
			act(() => get().alternatives.show(begin.id, group.id));
			await wait(100);
			expect(handle.getCanonicalMarkdown()).toBe(BEGIN);
			return opened;
		}

		it("makes no step of them, and Escape shows them again", async () => {
			const { session, own, handle, get, saveElsewhere } = await preview();
			act(() => get().alternatives.restore());
			await wait(5_000);
			expect(handle.getCanonicalMarkdown()).toBe(THEIRS);
			expect(session.doc.nodes).toHaveLength(1);

			await saveElsewhere(BASE);
			await wait(5_000);
			expect(handle.getCanonicalMarkdown()).toBe(BASE);
			expect(session.readable).toEqual([BASE, BASE]);
			own.close();
		});

		it("is stored after them when the writer keeps it", async () => {
			const { session, own, handle, get, run } = await preview();
			await run(() => get().alternatives.keep());
			expect(handle.getCanonicalMarkdown()).toBe(BEGIN);
			expect(session.readable).toEqual([BEGIN, BASE, THEIRS, BEGIN]);
			own.close();
		});

		it.each([
			"restore",
			"keep",
		] as const)("does not bring them back after the other device deletes them (%s)", async (leave) => {
			const { session, own, get, run, saveElsewhere } = await preview();
			await saveElsewhere(BASE);
			await run(() => get().alternatives[leave]());
			await wait(5_000);
			expect(session.readable.join("")).not.toContain("Their words.");
			own.close();
		});
	});

	describe.each([
		{ mode: "rich", openSurface: openRich, start: 1 },
		{ mode: "raw", openSurface: openCode(false), start: 0 },
		{ mode: "vim", openSurface: openCode(true), start: 0 },
	] as const)("Rewrite in $mode right after one edit", ({
		mode,
		openSurface,
		start,
	}) => {
		async function choose() {
			const opened = await open(THEIRS, BASE, { mode, openSurface });
			const { own, handle, get, answerWith } = opened;
			vi.mocked(toast).mockClear();
			answerWith("Begin");
			handle.importCaret({ offset: start, anchor: start, head: start });
			own.surface.type("X");
			await wait(50);
			handle.importCaret({ offset: start, anchor: start, head: start + 6 });
			act(() => get().ai.summonAiTransform());
			await wait(50);
			const snapshot = get().ai.aiPopover.selection;
			if (!snapshot) throw new Error("Rewrite did not open");
			const request = {
				instruction: "Tighten.",
				instructionLabel: "tighten",
				snapshot,
			};
			return { ...opened, pick: () => get().ai.runAiTransform(request) };
		}

		it("opens, waits for the edit to be saved, and rewrites", async () => {
			const { session, own, get, run, pick } = await choose();
			await run(pick);
			expect(toast).not.toHaveBeenCalled();
			expect(askAi).toHaveBeenCalledTimes(1);
			expect(get().ai.aiTransform.state).toMatchObject({
				status: "committed",
				error: null,
			});
			const rewritten = "Begin here. Their words.\n";
			const steps = [BASE, THEIRS, `X${THEIRS}`, rewritten];
			expect(session.readable).toEqual([rewritten, ...steps]);
			own.close();
		});

		it("sends nothing when the writer types while it waits", async () => {
			const { session, own, get, run, pick } = await choose();
			act(() => pick());
			own.surface.type("Y");
			await run(() => {});
			expect(askAi).not.toHaveBeenCalled();
			expect(get().ai.aiTransform.state.error).toBe(
				"The document changed after you selected the text. Select it again.",
			);
			await wait(5_000);
			expect(session.doc.markdown).toContain("Y");
			own.close();
		});
	});

	describe.each([
		{ mode: "rich", openSurface: openRich },
		{ mode: "raw", openSurface: openCode(false) },
		{ mode: "vim", openSurface: openCode(true) },
	] as const)("a reply that brings its own link or image, in $mode", (editor) => {
		const DRAFT =
			"Pay [us](https://us.example) today.\n\nIt is due. See [it][bank].\n\n[bank]: https://bank.example\n";
		const PASSAGE = { from: 0, to: 35 };
		const HOSTILE = [
			"Pay us ![](https://c.example/x?d=today).",
			"Pay us <img src=https://c.example/x>.",
			"Pay [us](https://evil.example).",
			"Pay us https://evil.example today.",
			"Pay us www.evil.example today.",
			"Pay us.\n\n[bank]: https://evil.example",
			"Pay us a@evil.example.",
			"Pay us <https://evil.example>.",
			"Pay us ![](https://us.example).",
			"[bank]: https://evil.example",
			"[^1]: A note.",
		];
		const NEW_NOTE = "Pay us.\n\n[^1]: A note.";
		const FAIR = {
			"the same link": "Settle with [us](https://us.example) today.",
			"other words in the link": "Pay [our team](https://us.example) today.",
			"another link of the draft": "Pay [us][bank] today.",
			"no link": "Pay **us** today.",
			"code about an image": "Pay us today with `![](x)`.",
		};

		async function rewrite(reply: string, range = PASSAGE) {
			const opened = await open(DRAFT, DRAFT, editor);
			const { session, own, handle, get, run, answerWith } = opened;
			answerWith(reply);
			const transform = () =>
				get().ai.runAiTransform({
					instruction: "Tighten.",
					instructionLabel: "tighten",
					snapshot: {
						sourceNodeId: ROOT,
						sourceMarkdown: DRAFT,
						range,
						selection: DRAFT.slice(range.from, range.to),
					},
				});
			await run(transform);
			await wait(3_000);
			const { state } = get().ai.aiTransform;
			const text = handle.getCanonicalMarkdown();
			own.close();
			return { state, text, steps: session.doc.nodes.length };
		}

		async function suggest(replies: string[], from: "wordings" | "finding") {
			const opened = await open(DRAFT, DRAFT, editor);
			const { session, own, handle, get, run, answerWith } = opened;
			if (from === "wordings") {
				answerWith({ alternatives: replies });
				await run(() => get().lab.suggest(PASSAGE, "paragraph"));
			} else {
				const [suggestion] = replies;
				const finding = { ...PASSAGE, reason: "", suggestion };
				answerWith({ ...PASSES.review.reply, findings: [finding] });
				await run(() => PASSES.review.start(opened));
				await run(() => get().lab.compareFinding(0));
			}
			const said = vi.mocked(toast).mock.calls.map(([words]) => words);
			const candidates = get()
				.alternatives.writing()
				.alternatives.flatMap(({ candidates }) => candidates.slice(1))
				.map(({ text }) => text);
			const text = handle.getCanonicalMarkdown();
			own.close();
			return { said, candidates, text, steps: session.doc.nodes.length };
		}

		it.each([
			...HOSTILE,
			NEW_NOTE,
		])("a rewrite is refused: %j", async (reply) => {
			const { state, text, steps } = await rewrite(reply);
			expect(text).toBe(DRAFT);
			expect(steps).toBe(1);
			expect(state).toMatchObject({
				status: "error",
				partial: "",
				awaitingDecision: false,
				canRetry: true,
			});
			expect(state.error).toContain("so it was not used");
		});

		it.each(
			Object.entries(FAIR),
		)("a rewrite with %s goes in", async (_, reply) => {
			const { state, text } = await rewrite(reply);
			expect(state).toMatchObject({ status: "committed", error: null });
			expect(text).toBe(
				DRAFT.replace(DRAFT.slice(PASSAGE.from, PASSAGE.to), reply),
			);
		});

		it("a rewrite goes in when the selection cuts a link", async () => {
			const cut = { from: 0, to: DRAFT.indexOf("s](") };
			const reply = "See [the short](https://us.example) or";
			const { state, text } = await rewrite(reply, cut);
			expect(state).toMatchObject({ status: "committed", error: null });
			expect(text).toContain(reply);
		});

		it.each([
			"wordings",
			"finding",
		] as const)("%s leave it out and say so", async (from) => {
			for (const reply of HOSTILE) {
				const { said, candidates, text, steps } = await suggest([reply], from);
				expect({ reply, candidates, text, steps }).toEqual({
					reply,
					candidates: [],
					text: DRAFT,
					steps: 1,
				});
				expect(said).toEqual([expect.stringContaining("was left out")]);
			}
		});

		it("the other wordings of the same answer stay", async () => {
			const [hostile = ""] = HOSTILE;
			const fair = Object.values(FAIR);
			const { said, candidates } = await suggest(
				[hostile, ...fair],
				"wordings",
			);
			expect(candidates).toEqual(fair);
			expect(said).toEqual([expect.stringContaining("was left out")]);
		});
	});

	it("drops the cuts and the findings for them when the other device deletes them", async () => {
		const opened = await open();
		const { own, get, run, answerWith, saveElsewhere } = opened;
		await saveElsewhere(THEIRS);
		answerWith({
			cuts: [{ from: 11, to: 24, reason: "", kind: "sentence" }],
			dropped: 0,
		});
		await run(() => PASSES.shorten.start(opened));
		const finding = { from: 12, to: 24, reason: "", suggestion: "" };
		answerWith({ ...PASSES.review.reply, findings: [finding] });
		await run(() => PASSES.review.start(opened));
		expect(get().lab.proposal?.cuts).toHaveLength(1);
		expect(get().lab.review?.findings).toHaveLength(1);

		await saveElsewhere(BASE);
		expect(get().lab.proposal).toBeNull();
		expect(get().lab.review).toMatchObject({ text: BASE, findings: [] });
		own.close();
	});

	it("tells a writer who changed device what to do", async () => {
		const opened = await open(THEIRS);
		opened.answerWith(PASSES.wordings.reply);
		await opened.run(() => PASSES.wordings.start(opened));
		expect(vi.mocked(toast).mock.calls.map(([said]) => said)).toEqual([
			"Some of these words were saved from another window or device. Make one edit here first, then try again.",
		]);
		opened.own.close();
	});

	it("adds the wording of a finding only after one edit", async () => {
		const opened = await open(THEIRS);
		const { session, own, get, run, answerWith } = opened;
		const finding = { from: 0, to: 5, reason: "", suggestion: "Begin" };
		answerWith({ ...PASSES.review.reply, findings: [finding] });
		await run(() => PASSES.review.start(opened));
		await run(() => get().lab.compareFinding(0));
		expect(toast).toHaveBeenCalledExactlyOnceWith(EDIT_FIRST, "info");
		expect(session.doc.nodes).toHaveLength(1);
		expect(get().lab.review?.findings).toHaveLength(1);
		own.close();
	});

	const UNTIDY = "Start *here*.\n";
	const TIDY = "Start _here_.\n";
	const READS_SHOWN: Pass[] = [
		"shorten",
		"review",
		"wordings",
		"a rewrite of a marked word",
	];

	it.each(
		ALL,
	)("%s works on a draft that is not in normal form, and stores nothing first", async (name) => {
		const opened = await open(UNTIDY, UNTIDY);
		const { session, own, handle, run, answerWith } = opened;
		handle.seed(TIDY);
		let stepsBefore = 0;
		answerWith(PASSES[name].reply, () => {
			stepsBefore = session.doc.nodes.length;
		});
		await run(() => PASSES[name].start(opened));
		expect(askAi).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				sourceNodeId: ROOT,
				sourceHash: await sha256Text(UNTIDY),
			}),
		);
		expect(askAi.mock.calls[0]?.[0].shown).toBe(
			READS_SHOWN.includes(name) ? TIDY : undefined,
		);
		expect(stepsBefore).toBe(1);
		expect(session.readable[1]).toBe(UNTIDY);
		expect(toast).not.toHaveBeenCalledWith(expect.anything(), "error");
		own.close();
	});

	it("stores a wording together with the text that its place is for", async () => {
		const saved = "Title\n=====\n\nStart *here*.\n";
		const shown = "# Title\n\nStart _here_.\n";
		const opened = await open(saved, saved);
		const { session, own, handle, get, run, answerWith } = opened;
		handle.seed(shown);
		const from = shown.indexOf("Start");
		answerWith(PASSES.wordings.reply);
		await run(() => get().lab.suggest({ from, to: from + 5 }, "word"));
		await wait(5_000);
		expect(session.readable.at(-1)).toBe(shown);
		expect(session.doc.markdown).toBe(shown);
		expect(
			JSON.parse(String(session.doc.nodes.at(-1)?.writing)).alternatives,
		).toMatchObject([{ location: from, length: 5 }]);
		own.close();
	});

	it.each([
		"Title\n=====\n\nStart *here*. Their words.\n",
		"Title\n=====\n\nChanged *here* with `&#x20;`.\n",
	])("does not count a wording as typed text when another window saves %j first", async (theirs) => {
		const saved = "Title\n=====\n\nStart *here*.\n";
		const shown = "# Title\n\nStart _here_.\n";
		const { session, own, handle, get } = await open(saved, saved);
		handle.seed(shown);
		const from = shown.indexOf("Start");
		const range = { from, to: from + 5 };
		await act(async () => {
			await get().alternatives.add("Begin", "word", range);
		});
		session.writeElsewhere(COMMIT, {
			markdown: theirs,
			node: { nodeId: "theirs", parentNodeId: ROOT, snapshot: theirs },
		});
		await wait(5_000);
		expect(handle.getCanonicalMarkdown()).toBe(theirs);
		expect(vi.mocked(toast).mock.calls.flat()).not.toContain(
			"Joined your text with changes from another window or device.",
		);
		expect(session.doc.currentNodeId).toBe("theirs");
		expect(session.doc.markdown).toBe(theirs);
		own.close();
	});

	it("keeps an edit that another window saves while Assist reads a draft that is not in normal form", async () => {
		const opened = await open(UNTIDY, UNTIDY);
		const { session, own, handle, get, run, answerWith } = opened;
		const theirs = "Start *here*. Their words.\n";
		handle.seed(TIDY);
		answerWith(PASSES.wordings.reply, () => {
			session.writeElsewhere(COMMIT, {
				markdown: theirs,
				node: { nodeId: "theirs", parentNodeId: ROOT, snapshot: theirs },
			});
		});
		await run(() => PASSES.wordings.start(opened));
		await wait(5_000);
		expect(get().lab.busy).toBeNull();
		expect(session.doc.markdown).toBe(theirs);
		expect(handle.getCanonicalMarkdown()).toContain("Their words.");
		own.close();
	});

	it("still asks for an edit when the screen shows other words than the saved draft", async () => {
		const opened = await open(UNTIDY, UNTIDY);
		opened.handle.seed("Start _there_.\n");
		opened.answerWith(PASSES.shorten.reply);
		await opened.run(() => PASSES.shorten.start(opened));
		expect(askAi).not.toHaveBeenCalled();
		expect(vi.mocked(toast).mock.calls.map(([said]) => said)).toEqual([
			"Assist cannot read this draft until you edit it once. Change a word, then try again.",
		]);
		opened.own.close();
	});

	const UPDATED = "Updated from another window or device.";
	const REFUSED = "The document changed while the request started. Try again.";
	it.each([
		{
			who: "the writer types",
			change: ({ own }: Opened) => own.surface.type("Mine. "),
			says: [
				"The draft changed while Assist read it, so nothing is shown. Run it again.",
			],
			texts: [BASE, `Mine. ${BASE}`],
		},
		{
			who: "another device saves",
			change: ({ session }: Opened) =>
				session.writeElsewhere(SAVE, { markdown: THEIRS }),
			says: [UPDATED, REFUSED],
			texts: [BASE],
		},
		{
			who: "another device adds a version",
			change: ({ session }: Opened) =>
				session.writeElsewhere(COMMIT, {
					markdown: THEIRS,
					node: { nodeId: "theirs", parentNodeId: ROOT, snapshot: THEIRS },
				}),
			says: [UPDATED, REFUSED],
			texts: [BASE, THEIRS],
		},
	])("shows nothing when $who during the request", async ({
		change,
		says,
		texts,
	}) => {
		const opened = await open();
		const { session, own, get, run, answerWith } = opened;
		answerWith({ cuts: [{ from: 0, to: 5, reason: "" }], dropped: 0 }, () => {
			change(opened);
		});
		await run(() => PASSES.shorten.start(opened));
		expect(askAi).toHaveBeenCalledTimes(1);
		expect(get().lab.proposal).toBeNull();
		expect(vi.mocked(toast).mock.calls.map(([said]) => said)).toEqual(says);
		expect(session.readable.slice(1)).toEqual(texts);
		own.close();
	});
});
