import type { EditorView } from "@codemirror/view";
import { getFunctionName } from "convex/server";
import type { Nodes } from "mdast";
import { act, createElement, createRef, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "@/lib/editor/codemirror/editor";
import {
	MilkdownEditor,
	type MilkdownEditorHandle,
} from "@/lib/editor/milkdown";
import { computePatch, encodePatch } from "@/lib/history/patch";
import { parseMarkdown } from "@/lib/markdown/parse";
import { charactersIn, textOf } from "@/lib/markdown/visible-text";
import type { Mode } from "@/lib/modes/types";
import type { OverflowNotes } from "@/lib/overflow/use-overflow-notes";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";
import { type WritingState, writingStateFor } from "@/lib/writing/state";

const answers = new Map<string, unknown>();
const comments: unknown[] = [];
const unanswered = () => new Promise(() => {});
const convex = { query: async () => null };
const acknowledge = async () => ({ acknowledged: true, status: "succeeded" });
let revision = 1;
const commitEdit = async ({ node }: { node: { nodeId: string } }) => {
	revision += 1;
	return {
		committed: true,
		headNodeId: node.nodeId,
		updatedAt: revision,
		pointerRevision: revision,
	};
};
const mutations = new Map<string, unknown>([
	["ai/runs:acknowledge", acknowledge],
	["documents:commitEdit", commitEdit],
]);
const auth = { getToken: async () => "token", isSignedIn: true };
vi.mock("convex/react", () => ({
	useMutation: (mutation: never) =>
		mutations.get(getFunctionName(mutation)) ?? unanswered,
	useAction: () => unanswered,
	useConvex: () => convex,
	useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
	useQueries: (requests: Record<string, { query: never }>) =>
		Object.fromEntries(
			Object.entries(requests).map(([key, { query }]) => [
				key,
				answers.get(getFunctionName(query).split(":")[1] ?? "") ??
					answers.get(key),
			]),
		),
}));
const toast = vi.hoisted(() => {
	vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://recto.test");
	return vi.fn();
});
vi.mock("@/lib/ui/toast", () => ({ toast }));
const shownWording = vi.hoisted(() => vi.fn());
vi.mock("@/lib/markdown/splice", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/lib/markdown/splice")>();
	shownWording.mockImplementation(original.shownWording);
	return { ...original, shownWording };
});
vi.mock("@clerk/nextjs", () => ({
	useAuth: () => auth,
}));
vi.mock("@/lib/review/use-access-query", () => ({
	useAccessQuery: () => ({ data: comments, error: null }),
}));

const { useDocumentHistory } = await import(
	"@/lib/history/use-document-history"
);
const { useAlternatives } = await import("@/lib/writing/use-alternatives");
const { useWritingActions } = await import("@/lib/writing/use-writing-actions");
const { useOverflowMoves } = await import("@/lib/overflow/use-overflow-moves");
const { useAiFeatures } = await import("./use-ai-features");
const { useCommentHighlights } = await import("./use-comment-highlights");

const ROUNDS = 1;
const DOCUMENT = "draft" as Id<"documents">;
const PANE = "pane";
const workspace = { activePaneId: PANE } as WorkspaceState;
let close = () => {};

beforeEach(() => {
	Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => close());

function nodeOf(nodeId: string, parentNodeId: string | null, text: object) {
	return { nodeId, parentNodeId, patch: "", createdAt: 1, ...text };
}

async function openDraft(
	first: string,
	writing?: WritingState,
	rich?: RefObject<MilkdownEditorHandle | null>,
) {
	let activeMode: Mode = rich ? "rich" : "raw";
	const editor = createRef<CodeMirrorEditorHandle>();
	const getEditorHandle = () => rich?.current ?? editor.current;
	const registry = {
		getPrimaryHandle: getEditorHandle,
	} as unknown as DocumentModelRegistry;
	let stored = "";
	const notes = {
		currentText: () => stored,
		replaceAndSave: async (text: string) => {
			stored = text;
			return true;
		},
	} as OverflowNotes;

	let latestHistory: ReturnType<typeof useDocumentHistory> | null = null;
	const getController = () => latestHistory;
	const getActiveMarkdown = () =>
		getEditorHandle()?.getCanonicalMarkdown() ?? "";
	const openComments = () => {};
	const setPaneDocument = () => {};

	function useDraft(head: string, markdown: string, revision: number) {
		const history = useDocumentHistory({
			documentId: DOCUMENT,
			getEditorHandle,
			serverCurrentNodeId: head,
			serverMarkdown: markdown,
			serverUpdatedAt: revision,
			serverPointerRevision: revision,
			serverMarkdownHeadNodeId: head,
			enabled: true,
			origin: "this-device",
			recoveryReady: true,
		});
		latestHistory = history;
		const deps = {
			registry,
			activeDocId: DOCUMENT,
			activePaneId: PANE,
			activeMode,
			getController,
		};
		return {
			history,
			alternatives: useAlternatives(deps),
			writing: useWritingActions(deps),
			overflow: useOverflowMoves({ ...deps, notes }),
			comments: useCommentHighlights({
				...deps,
				workspace,
				canComment: true,
				getActiveMarkdown,
				syncedMarkdown: "",
				openComments,
			}),
			ai: useAiFeatures({
				...deps,
				workspace,
				getActiveMarkdown,
				effectiveAiEnabled: true,
				aiTransformMode: "replace",
				setPaneDocument,
			}),
		};
	}
	let draft: ReturnType<typeof useDraft> | undefined;
	function Host(props: { head: string; markdown: string; revision: number }) {
		draft = useDraft(props.head, props.markdown, props.revision);
		const onChange = () => draft?.history.recordChange();
		return rich
			? createElement(MilkdownEditor, { ref: rich, onChange })
			: createElement(CodeMirrorEditor, {
					ref: editor,
					vimEnabled: false,
					onChange,
				});
	}
	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);
	close = () => {
		act(() => root.unmount());
		container.remove();
		answers.clear();
	};
	const show = (head: string, markdown: string, revision: number) =>
		act(async () =>
			root.render(createElement(Host, { head, markdown, revision })),
		);
	const nodes = [
		nodeOf("root", null, {
			snapshot: first,
			...(writing ? { writing: JSON.stringify(writing) } : {}),
		}),
	];
	answers.set("0:open", { nodes, next: null });
	await show("root", first, 1);
	const use = () => {
		if (!draft) throw new Error("The draft is not open");
		return draft;
	};
	const view = (): EditorView => {
		const live = editor.current?.getCmView();
		if (!live) throw new Error("The editor is not open");
		return live;
	};
	const typed = () => view().state.doc.toString();
	return {
		use,
		handle: () => editor.current,
		view,
		typed,
		notes: () => stored,
		canonical: () => editor.current?.getCanonicalMarkdown() ?? "",
		recorded: () => use().history.getRecordedText(),
		run: (work: (now: ReturnType<typeof use>) => unknown) =>
			act(async () => {
				await work(use());
			}),
		type: (from: number, to: number, insert: string) =>
			view().dispatch({
				changes: { from, to, insert },
				userEvent: "input.type",
			}),
		select: (text: string) => {
			const anchor = typed().indexOf(text);
			view().dispatch({ selection: { anchor, head: anchor + text.length } });
		},
		switchTo: async (next: Mode) => {
			activeMode = next;
			await show("root", first, 1);
		},
		receive: async (markdown: string) => {
			answers.set("0:open", {
				nodes: [
					...nodes,
					nodeOf("later", "root", {
						patch: encodePatch(computePatch(first, markdown)),
					}),
				],
				next: null,
			});
			await show("later", markdown, 2);
		},
	};
}

describe("commands on selected text in Markdown mode", () => {
	const TYPED =
		"Title_one\n===\n\n\n\nSet max_retry_count, see [draft]. Cut me_now. Tail.";
	const SELECTED = "Cut me_now.";
	const CANONICAL = "Cut me\\_now.";

	async function openTyped() {
		const draft = await openDraft("");
		await act(async () => {
			draft.type(0, draft.typed().length, TYPED);
			draft.use().history.flush();
			draft.select(SELECTED);
		});
		return draft;
	}

	it("stashes the selected text", async () => {
		const draft = await openTyped();
		await draft.run(({ overflow }) => overflow.stash());
		expect(draft.notes()).toBe(SELECTED);
		expect(draft.canonical()).toContain("see \\[draft].  Tail.");
	});

	it("keeps the bold around a passage that is stashed or rewritten", async () => {
		vi.stubGlobal("fetch", async () => new Response("new text"));
		const draft = await openDraft("One **two three four** five. A. End.\n");
		await act(async () => draft.select("four** five"));
		await draft.run(({ overflow }) => overflow.stash());
		expect(draft.notes()).toBe("**four** five");
		expect(draft.canonical()).toBe("One **two three** . A. End.\n");
		await act(async () => draft.select("One **two"));
		await draft.run(({ ai }) => ai.summonAiTransform());
		const snapshot = draft.use().ai.aiPopover.selection;
		if (!snapshot) throw new Error("Nothing is selected");
		expect(snapshot.selection).toBe("One **two**");
		await draft.run(({ ai }) =>
			ai.aiTransform.transform({
				instruction: "tighten",
				instructionLabel: "tighten",
				snapshot,
			}),
		);
		vi.unstubAllGlobals();
		expect(draft.recorded()).toBe("new text **three** . A. End.\n");
	});

	it("acts on no other word when only spaces are selected", async () => {
		const draft = await openDraft("Alpha beta gamma.\n");
		await act(async () => draft.select(" "));
		await draft.run(async ({ alternatives, ai, writing }) => {
			alternatives.open();
			ai.summonAiTransform();
			writing.toggleGhost();
		});
		const { alternatives, ai } = draft.use();
		expect(alternatives.targets).toBeNull();
		expect(ai.aiPopover.selection).toBeNull();
		expect(alternatives.writing().ghosts).toEqual([]);
	});

	it("gives the caret in a draft that holds private-use characters", async () => {
		const draft = await openDraft("");
		await act(async () => draft.type(0, 0, "A \uE000\uE002 a_b and target.\n"));
		const anchor = draft.typed().indexOf("target");
		await act(async () => draft.view().dispatch({ selection: { anchor } }));
		expect(draft.handle()?.getMarkdownCaret?.()).toBe(
			draft.canonical().indexOf("target"),
		);
	});

	it("moves a note to the caret", async () => {
		const draft = await openTyped();
		const anchor = draft.typed().indexOf("Tail");
		draft.view().dispatch({ selection: { anchor } });
		await draft.run(({ overflow }) => overflow.moveIntoDraft(0, "Note. "));
		expect(draft.canonical()).toContain("me\\_now. Note. Tail.");
	});

	it("leaves out the selected text", async () => {
		const draft = await openTyped();
		await draft.run(({ writing }) => writing.toggleGhost());
		const text = draft.canonical();
		const ghosts = writingStateFor(text, draft.use().history)?.ghosts ?? [];
		expect(
			ghosts.map((at) => text.slice(at.location, at.location + at.length)),
		).toEqual([CANONICAL]);
	});

	it("compares wordings of the selected text", async () => {
		const draft = await openTyped();
		await draft.run(({ alternatives }) => alternatives.open());
		const { targets } = draft.use().alternatives;
		const range = targets?.ranges[targets.initial];
		expect(draft.canonical().slice(range?.from, range?.to)).toBe(CANONICAL);
	});

	it("rewrites the selected text", async () => {
		const draft = await openTyped();
		await draft.run(({ ai }) => ai.summonAiTransform());
		const { selection } = draft.use().ai.aiPopover;
		expect(selection?.selection).toBe(CANONICAL);
		expect(
			draft.canonical().slice(selection?.range.from, selection?.range.to),
		).toBe(CANONICAL);
	});

	it.each([
		"review: fix tone",
		"review:",
	])("does not record a rewrite with the instruction %j as a suggestion", async (instruction) => {
		vi.stubGlobal("fetch", async () => new Response("Keep me."));
		const draft = await openTyped();
		await draft.run(({ ai }) => ai.summonAiTransform());
		const snapshot = draft.use().ai.aiPopover.selection;
		if (!snapshot) throw new Error("Nothing is selected");
		await draft.run(({ ai }) =>
			ai.aiTransform.transform({
				instruction,
				instructionLabel: instruction,
				snapshot,
			}),
		);
		vi.unstubAllGlobals();
		expect(draft.recorded()).toContain("Keep me. Tail.");
		const origins = draft.use().history.nodes.map(({ origin }) => origin);
		expect(origins).toContain(`ai: ${instruction}`);
		expect(
			origins.filter((origin) => origin?.startsWith("ai:review:")),
		).toEqual([]);
	});

	it("comments on the selected text and shows it again", async () => {
		const draft = await openTyped();
		await draft.run((now) => now.comments.summonAddComment());
		const anchor = draft.use().comments.commentDraft?.anchor;
		expect(anchor?.quote).toBe(CANONICAL);
		await draft.run((now) => anchor && now.comments.jumpToComment(anchor));
		expect(draft.view().state.selection.main.head).toBe(
			draft.typed().indexOf(SELECTED),
		);
		const from = draft.canonical().indexOf(CANONICAL);
		draft.handle()?.setCommentHighlights([
			{
				commentId: "comment",
				from,
				to: from + CANONICAL.length,
				resolved: false,
			},
		]);
		expect(
			draft.view().dom.querySelector(".recto-comment-mark")?.textContent,
		).toBe(SELECTED);
	});
});

async function openRich(markdown: string, writing?: WritingState) {
	const rich = createRef<MilkdownEditorHandle>();
	const draft = await openDraft(markdown, writing, rich);
	await vi.waitFor(() =>
		act(async () => expect(rich.current?.getPmView()).toBeTruthy()),
	);
	const handle = rich.current;
	const pm = handle?.getPmView();
	if (!handle || !pm) throw new Error("The editor is not open");
	await vi.waitFor(() =>
		act(async () => expect(handle.getCanonicalMarkdown()).toBe(markdown)),
	);
	const placeOf = (words: string) => {
		const characters: { text: string; at: number }[] = [];
		pm.state.doc.descendants(({ text = "" }, at) => {
			for (const [index, character] of text.split("").entries())
				characters.push({ text: character, at: at + index });
		});
		const start = characters
			.map(({ text }) => text)
			.join("")
			.indexOf(words);
		const anchor = characters[start]?.at ?? -1;
		const head = (characters[start + words.length - 1]?.at ?? -1) + 1;
		return { anchor, head };
	};
	const select = (words: string | { at: number }) =>
		act(async () => {
			if (typeof words !== "string") {
				const { at } = words;
				handle.importCaret({ offset: at, anchor: at, head: at });
				return;
			}
			const { anchor, head } = placeOf(words);
			handle.importCaret({ offset: head, anchor, head });
		});
	const typeAfter = (words: string, text: string) =>
		pm.dispatch(pm.state.tr.insertText(text, placeOf(words).head));
	const typeAtEnd = (text: string) =>
		pm.dispatch(pm.state.tr.insertText(text, pm.state.doc.content.size - 1));
	return { ...draft, handle, select, typeAfter, typeAtEnd };
}

describe("wordings of marked text in Rich", () => {
	it.each([
		["bold", "One **bold** end.\n", "bold", "One **new** end.\n"],
		["italic", "One _slanted_ end.\n", "slanted", "One _new_ end.\n"],
		["starred italic", "One *slanted* end.\n", "slanted", "One *new* end.\n"],
		["both", "One **_both_** end.\n", "both", "One **_new_** end.\n"],
		["both, in stars", "One ***both*** end.\n", "both", "One ***new*** end.\n"],
		["struck", "One ~~gone~~ end.\n", "gone", "One ~~new~~ end.\n"],
		[
			"a link",
			'Go [home](https://x.example "A b") now.\n',
			"home",
			'Go [new](https://x.example "A b") now.\n',
		],
		[
			"a reference link",
			"Go [home][id] now.\n\n[id]: https://x.example\n",
			"home",
			"Go [new][id] now.\n\n[id]: https://x.example\n",
		],
		["inline code", "Use `retry` now.\n", "retry", "Use `new` now.\n"],
		[
			"bold words",
			"One **two three** end.\n",
			"two three",
			"One **new** end.\n",
		],
		[
			"bold at the start of a paragraph",
			"First.\n\n**Bold** end.\n",
			"Bold",
			"First.\n\n**new** end.\n",
		],
		[
			"bold at the end of a paragraph",
			"One **bold**\n\nLast.\n",
			"bold",
			"One **new**\n\nLast.\n",
		],
		["a bold paragraph", "**bold**\n", "bold", "**new**\n"],
		[
			"part of a bold word",
			"One **bold** end.\n",
			"bol",
			"One **newd** end.\n",
		],
		["a partly bold word", "One **the**sis end.\n", "thesis", "One new end.\n"],
		["plain text", "One bold end.\n", "bold", "One new end.\n"],
	])("keeps the marks around %s", async (_, markdown, words, expected) => {
		const draft = await openRich(markdown);
		await draft.select(words);
		await draft.run(({ alternatives }) => alternatives.open());
		const targets = draft.use().alternatives.targets;
		const range = targets?.ranges[targets.initial];
		if (!targets || !range) throw new Error("There is nothing to compare");
		await draft.run(({ alternatives }) =>
			alternatives.add("new", targets.initial, range),
		);
		const wordings = () => {
			const { alternatives } = draft.use();
			const [group] = alternatives.writing().alternatives;
			if (!group) throw new Error("There are no wordings");
			return {
				group,
				shown: group.candidates.map(({ text }) =>
					alternatives.shownAs(text, group),
				),
			};
		};
		const { group, shown } = wordings();
		expect(shown).toEqual([words, "new"]);
		const wording = group.candidates[1]?.id ?? "";
		await draft.run(({ alternatives }) => alternatives.show(wording, group.id));
		expect(draft.handle.getCanonicalMarkdown()).toBe(expected);
		expect(wordings().shown).toEqual([words, "new"]);
		await draft.run(({ alternatives }) => alternatives.keep());
		expect(draft.recorded()).toBe(expected);
		await draft.run(({ history }) => history.undo());
		expect(draft.recorded()).toBe(markdown);
		expect(draft.handle.getCanonicalMarkdown()).toBe(markdown);
	});

	it.each([
		["the word is selected", "bold"],
		["the caret is in the word", { at: 7 }],
	])("still opens wordings that were saved with their marks when %s", async (_, selected) => {
		const markdown = "One **bold** end.\n";
		const draft = await openRich(markdown, {
			version: 1,
			ghosts: [],
			alternatives: [
				{
					id: "passage",
					scope: "word",
					location: 4,
					length: 8,
					candidates: [
						{ id: "bold", text: "**bold**", author: "human" },
						{ id: "new", text: "new", author: "human" },
					],
					activeId: "bold",
					detached: false,
				},
			],
		});
		await draft.select(selected);
		await draft.run(({ alternatives }) => alternatives.open());
		const { targets, writing, shownAs } = draft.use().alternatives;
		expect(targets?.ranges.word).toEqual({ from: 4, to: 12 });
		const [group] = writing().alternatives;
		expect(group?.candidates.map(({ text }) => shownAs(text, group))).toEqual([
			"bold",
			"new",
		]);
	});

	it.each([
		["a heading", "# Old title\n\nBody.\n", "Old", "Old title", "Old title"],
		["a list", "- One item.\n- Two item.\n", "Two", "Two item.", undefined],
		["a list item", "- One item.\n", "item", "One item.", "One item."],
		["a numbered item", "1. One item.\n", "One", "One item.", "One item."],
		["a task", "- [ ] One item.\n", "item", "One item.", "One item."],
		["a quote", "> Old line.\n", "Old", "Old line.", "Old line."],
		[
			"a quote of two lines",
			"> First line.\n> Second line.\n",
			"First",
			"First line.",
			undefined,
		],
		[
			"the second line of a quote",
			"> First line.\n> Second line.\n> Third line.\n",
			"Second",
			"Second line.",
			undefined,
		],
		[
			"the second line of a quote in a quote",
			"> > First line.\n> > Second line.\n",
			"Second",
			"Second line.",
			undefined,
		],
		[
			"the second line of a quote in a list",
			"- > First line.\n  > Second line.\n",
			"Second",
			"Second line.",
			undefined,
		],
		["a list in a quote", "> - Old line.\n", "Old", "Old line.", "Old line."],
		["a bold heading", "# **Old title**\n", "Old", "Old title", "Old title"],
		["plain text", "Old line. Last.\n", "Old", "Old line.", "Old line. Last."],
	])("leaves the mark of the block out of a passage in %s", async (_, markdown, words, sentence, paragraph) => {
		const draft = await openRich(markdown);
		await draft.select(words);
		await draft.run(({ alternatives }) => alternatives.open());
		const ranges = draft.use().alternatives.targets?.ranges ?? {};
		const textIn = (range?: { from: number; to: number }) =>
			range && markdown.slice(range.from, range.to);
		expect([textIn(ranges.sentence), textIn(ranges.paragraph)]).toEqual([
			sentence,
			paragraph,
		]);
		if (!ranges.sentence) return;
		const range = ranges.sentence;
		await draft.run(({ alternatives }) =>
			alternatives.add("New words", "sentence", range),
		);
		const [group] = draft.use().alternatives.writing().alternatives;
		await draft.run(({ alternatives }) =>
			alternatives.show(group?.candidates[1]?.id ?? "", group?.id ?? ""),
		);
		expect(draft.handle.getCanonicalMarkdown()).toBe(
			markdown.replace(sentence, "New words"),
		);
	});

	it("does not compare a selection over several blocks", async () => {
		toast.mockClear();
		const draft = await openRich("- One item.\n- Two item.\n");
		await draft.select("item.Two");
		await draft.run(({ alternatives }) => alternatives.open());
		expect(draft.use().alternatives.targets).toBeNull();
		expect(toast).toHaveBeenCalledWith(
			"Select words in one paragraph to compare.",
			"info",
		);
	});

	it("shows the mark of a block that a saved passage holds", async () => {
		const draft = await openRich("# Old title\n\nBody.\n", {
			version: 1,
			ghosts: [],
			alternatives: [
				{
					id: "passage",
					scope: "sentence",
					location: 0,
					length: "# Old title".length,
					candidates: [
						{ id: "old", text: "# Old title", author: "human" },
						{ id: "new", text: "New title", author: "human" },
					],
					activeId: "old",
					detached: false,
				},
			],
		});
		await draft.select("Old");
		await draft.run(({ alternatives }) => alternatives.open());
		const { targets, writing, shownAs } = draft.use().alternatives;
		expect(targets?.ranges.sentence).toEqual({ from: 0, to: 11 });
		const [group] = writing().alternatives;
		expect(group?.candidates.map(({ text }) => shownAs(text, group))).toEqual([
			"# Old title",
			"New title",
		]);
	});

	async function previewIn(markdown: string, words: string, wording: string) {
		const draft = await openRich(markdown);
		await draft.select(words);
		await draft.run(({ alternatives }) => alternatives.open());
		const targets = draft.use().alternatives.targets;
		const range = targets?.ranges[targets.initial];
		if (!targets || !range) throw new Error("There is nothing to compare");
		await draft.run(({ alternatives }) =>
			alternatives.add(wording, targets.initial, range),
		);
		const [group] = draft.use().alternatives.writing().alternatives;
		const id = group?.candidates[1]?.id;
		if (!group || !id) throw new Error("There are no wordings");
		await draft.run(({ alternatives }) => alternatives.show(id, group.id));
		return draft;
	}

	it.each([
		[
			"bold",
			"One **bold** end.\n",
			"bold",
			"foo**",
			"One **foo\\*\\*** end.\n",
		],
		[
			"a link",
			"Go [home](https://x.example) now.\n",
			"home",
			"a]b",
			"Go [a\\]b](https://x.example) now.\n",
		],
	])("shows special characters as the writer typed them in %s", async (_, markdown, words, wording, expected) => {
		const draft = await previewIn(markdown, words, wording);
		expect(draft.handle.getCanonicalMarkdown()).toBe(expected);
		const shown = () => {
			const { alternatives } = draft.use();
			const [group] = alternatives.writing().alternatives;
			return group?.candidates.map(({ text }) =>
				alternatives.shownAs(text, group),
			);
		};
		expect(shown()).toEqual([words, wording]);
		await draft.run(({ alternatives }) => alternatives.keep());
		expect(draft.recorded()).toBe(expected);
		expect(shown()).toEqual([words, wording]);
		await draft.select(wording.slice(0, 1));
		await draft.run(({ alternatives }) => alternatives.open());
		const from = markdown.indexOf(words);
		const to = from + expected.length - markdown.length + words.length;
		expect(draft.use().alternatives.targets?.ranges.word).toEqual({ from, to });
		await draft.run(({ alternatives }) => {
			const [group] = alternatives.writing().alternatives;
			alternatives.show(group?.candidates[0]?.id ?? "", group?.id ?? "");
			return alternatives.keep();
		});
		expect(draft.recorded()).toBe(markdown);
	});

	it.each([
		["a backtick in code", "Use `retry` now.\n", "retry", "a`b"],
		["bold in bold", "One **bold** end.\n", "bold", "**Hey**"],
		["italic in italic", "One _slanted_ end.\n", "slanted", "so *very* new"],
		["italic in all of a bold passage", "One **bold** end.\n", "bold", "*Hey*"],
	])("says so when a wording would put %s", async (_, markdown, words, wording) => {
		toast.mockClear();
		const draft = await previewIn(markdown, words, wording);
		expect(draft.handle.getCanonicalMarkdown()).toBe(markdown);
		expect(toast).toHaveBeenCalledWith(
			expect.stringContaining("would break the formatting around it"),
			"info",
		);
	});

	it.each([
		["tilted", "One _tilted_ end. More.\n"],
		["foo*", "One _foo\\*_ end. More.\n"],
	])("keeps %s when text is typed beside starred italics", async (wording, expected) => {
		const draft = await previewIn("One *slanted* end.\n", "slanted", wording);
		await draft.run(({ alternatives }) => {
			const kept = alternatives.keep();
			draft.typeAtEnd(" More.");
			return kept;
		});
		expect(draft.handle.getCanonicalMarkdown()).toBe(expected);
		const [group] = draft.use().alternatives.writing().alternatives;
		expect(group?.detached).toBe(false);
		expect(group?.candidates[0]?.text).toBe("slanted");
		expect(group?.activeId).toBe(group?.candidates[1]?.id);
	});

	const PLACES = {
		"plain text": ["Start ", " end."],
		bold: ["Start **", "** end."],
		"part of bold": ["Start **some ", " more** end."],
		italic: ["Start _", "_ end."],
		struck: ["Start ~~", "~~ end."],
		"a link": ["Start [", '](https://x.example "A b") end.'],
		"a reference link": ["Start [", "][id] end.\n\n[id]: https://x.example"],
		code: ["Start `", "` end."],
		"bold italic": ["Start _**", "**_ end."],
		"a bold link": ["Start **[", "](https://x.example)** end."],
		"a heading": ["## Start **", "** end.\n\nLast."],
		"a list": ["- One.\n- Start _", "_ end.\n- Last."],
		"a quote": ["> Start ", " end.\n\nLast."],
		"a table": ["| Start | **", "** end. |\n| ----- | --- |\n| one   | two |"],
		"a paragraph of its own": ["Start\n\n**", "**\n\n end."],
	} as const;

	const IMAGE = "![cat](https://x.y/a.png)";
	const SENTENCES = {
		"a heading's sentence": {
			around: ["Start.\n\n# ", "\n\nLast."],
			words: "Old wave.",
		},
		"a list item with a flag": {
			around: ["Start.\n\n- One.\n- ", "\n- Last."],
			words: "Old<!--flag: rework--> wave.",
		},
		"a numbered item with an image": {
			around: ["Start.\n\n1. ", "\n\nLast."],
			words: `Old ${IMAGE} wave.`,
		},
		"a quote with a footnote": {
			around: ["Start.\n\n> ", "\n\n[^1]: Note."],
			words: "Old[^1] wave.",
		},
		"a list in a quote": {
			around: ["Start.\n\n> - ", "\n> - Last."],
			words: "Old wave.",
		},
		"a heading with HTML": {
			around: ["Start.\n\n## ", "\n\nLast."],
			words: "Old <kbd>big</kbd> wave.",
		},
	} as const;

	const REWRITTEN_BY_RICH = ["a reference link", "a table"];

	const marksIn = (markdown: string, isRewritten: boolean) =>
		charactersIn(markdown, markdown).map(({ text, marks }) => ({
			text,
			marks: isRewritten ? "" : marks,
		}));

	const blocksIn = (markdown: string) => {
		const blocks: { kind: string; text: string }[] = [];
		const walk = (node: Nodes, outer: string) => {
			const depth = "depth" in node ? node.depth : "";
			const kind = `${outer}/${node.type}${depth}`;
			if (["paragraph", "heading", "tableCell"].includes(node.type))
				blocks.push({ kind, text: textOf(node) });
			else if ("children" in node)
				for (const child of node.children) walk(child, kind);
		};
		walk(parseMarkdown(markdown), "");
		return blocks;
	};

	it.each([
		...Object.entries(PLACES).map(
			([place, around]) => [place, around, null] as const,
		),
		...Object.entries(SENTENCES).map(
			([place, { around, words }]) => [place, around, words] as const,
		),
	])("chooses, goes back, types, undoes and reopens any wordings in %s", async (place, [
		start,
		end,
	], sentence) => {
		let seed = place.length * 7919 + end.length;
		const pick = <T>(from: readonly T[]): T => {
			seed = (seed * 48271) % 2147483647;
			return from[seed % from.length] as T;
		};
		const usual = ["new", "*Hey*", "**Hey**", "foo*bar", "foo_bar", " x "];
		const pieces = [
			..."*_~`[]()<>\\&;#!|-.+ \n",
			..."aé",
			"1. ",
			"**b**",
			"_c_",
			"~~d~~",
			"`e`",
			"[f](g)",
			...(sentence
				? ["<!--flag: new-->", "[^1]", IMAGE, "<kbd>", "</kbd>", "2*3*4"]
				: []),
		];
		let chosen = 0;
		for (let round = 0; round < ROUNDS; round++) {
			const words = sentence ?? pick(["old", "two words"]);
			const original = `${start}${words}${end}\n`;
			const wordings = [
				pick(usual),
				`a${Array.from({ length: 1 + (seed % 5) }, () => pick(pieces)).join("")}`,
			];
			let unchosen = original;
			let draft = await openRich(original);
			const read = () => draft.handle.getCanonicalMarkdown();
			const passage = () => {
				const { alternatives } = draft.use().alternatives.writing();
				if (!alternatives[0]) throw new Error("There are no wordings");
				return alternatives[0];
			};
			const choose = async (id: string) => {
				await draft.run(({ alternatives }) =>
					alternatives.show(id, passage().id),
				);
				await draft.run(({ alternatives }) => alternatives.keep());
			};
			await draft.select(sentence ? "Old" : words);
			for (const wording of wordings)
				await draft.run(({ alternatives }) => {
					const targets = alternatives.open();
					const isLong = sentence?.includes(IMAGE);
					const long = isLong ? "paragraph" : "sentence";
					const scope = sentence ? long : targets?.initial;
					const range = scope && targets?.ranges[scope];
					if (!range) throw new Error("There is no passage");
					expect(read().slice(range.from, range.to)).toBe(words);
					return alternatives.add(wording, scope, range);
				});
			const isOwn = ({ text }: { text: string }) =>
				text.includes(sentence ? "Old" : words);
			const own = blocksIn(original).findIndex(isOwn);
			const [first = ""] = passage().candidates.map(({ id }) => id);
			const where = () => JSON.stringify([original, wordings, read()]);
			const check = () => {
				const { location, length, detached, activeId, candidates } = passage();
				const shown = marksIn(read(), detached);
				const before = marksIn(unchosen, detached);
				const from = charactersIn(unchosen, unchosen).findIndex(
					(character) => character.from >= unchosen.indexOf(words),
				);
				const until = charactersIn(unchosen, unchosen).filter(
					(character) =>
						character.from < unchosen.indexOf(words) + words.length,
				);
				const after = before.slice(until.length);
				const held = shown.slice(from, shown.length - after.length);
				const wording =
					candidates.find(({ id }) => id === activeId)?.text ?? "";
				const panel = draft.use().alternatives.shownAs(wording, passage());
				const [old, now] = [blocksIn(unchosen), blocksIn(read())];
				expect(
					now.map(({ kind }) => kind),
					where(),
				).toEqual(old.map(({ kind }) => kind));
				expect(now.toSpliced(own, 1), where()).toEqual(old.toSpliced(own, 1));
				expect(shown.slice(0, from), where()).toEqual(before.slice(0, from));
				expect(shown.slice(from + held.length), where()).toEqual(after);
				const written = held.map(({ text }) => text).join("");
				expect(written.replaceAll("[^1]", ""), where()).toBe(
					panel.replace(/\s/g, "").replaceAll("[^1]", ""),
				);
				for (const { marks } of held)
					expect(marks.startsWith(before[from]?.marks ?? ""), where()).toBe(
						true,
					);
				if (detached) expect(REWRITTEN_BY_RICH, where()).toContain(place);
				else
					expect(read().slice(location, location + length), where()).toBe(
						wording,
					);
			};
			for (const step of [
				"choose",
				"choose",
				"back",
				"choose",
				"type",
				"choose",
				"back",
			]) {
				if (passage().detached) break;
				if (step === "type") {
					await act(async () => {
						draft.typeAfter("Start", "X");
						draft.use().history.flush();
					});
					unchosen = unchosen.replace("Start", "StartX");
				} else if (step === "back") {
					await choose(first);
					expect(read(), where()).toBe(unchosen);
				} else {
					const id = pick(passage().candidates.slice(1)).id;
					await choose(id);
					if (passage().activeId === id) chosen++;
				}
				check();
			}
			await choose(passage().candidates[1]?.id ?? "");
			check();
			const saved = {
				markdown: read(),
				state: draft.use().alternatives.writing(),
				isAttached: !passage().detached,
			};
			for (let step = 0; step < 12; step++)
				await draft.run(({ history }) => history.undo());
			expect(read(), where()).toBe(original);
			close();
			if (!saved.isAttached) continue;
			draft = await openRich(saved.markdown, saved.state);
			check();
			await choose(first);
			expect(read(), where()).toBe(unchosen);
			close();
		}
		expect(chosen).toBeGreaterThan(0);
	});

	it("changes the article before a marked word", async () => {
		const draft = await previewIn(
			"It was a **big** house.\n",
			"big",
			"enormous",
		);
		await vi.waitFor(() =>
			expect(draft.handle.getCanonicalMarkdown()).toBe(
				"It was an **enormous** house.\n",
			),
		);
		const { alternatives } = draft.use();
		const [group] = alternatives.writing().alternatives;
		expect(alternatives.previewGroupId).toBe(group?.id);
		await draft.run(({ alternatives }) => alternatives.keep());
		await vi.waitFor(() =>
			expect(draft.recorded()).toBe("It was an **enormous** house.\n"),
		);
	});

	it("reads a wording for the panel again only when the draft changed", async () => {
		const draft = await openRich("One **bold** end.\n");
		const group = { id: "passage", location: 6, length: 4 };
		const read = () => {
			shownWording.mockClear();
			for (const text of ["new", "Array<string>"])
				draft.use().alternatives.shownAs(text, group);
			return shownWording.mock.calls.length;
		};
		expect([read(), read()]).toEqual([2, 0]);
		await act(async () => draft.typeAtEnd(" More."));
		expect([read(), read()]).toEqual([2, 0]);
	});

	it("shows signs that are not marks", async () => {
		const draft = await openRich("Use 5 \\* 3 and `a*b` now.\n");
		await draft.run(({ alternatives }) => {
			const id = "passage";
			const group = { id, location: 4, length: 6 };
			expect(alternatives.shownAs("5 \\* 3", group)).toBe("5 * 3");
			expect(alternatives.shownAs("5 * 3", group)).toBe("5 * 3");
			expect(alternatives.shownAs("# five", group)).toBe("# five");
			const first = { id, location: 0, length: 3 };
			expect(alternatives.shownAs("# five", first)).toBe("# five");
			expect(alternatives.shownAs("- five", first)).toBe("- five");
			const code = { id, location: 16, length: 3 };
			expect(alternatives.shownAs("*x*", code)).toBe("*x*");
		});
	});
});

describe("wordings of marked text in Markdown", () => {
	it("compares the marks that the writer selected", async () => {
		const draft = await openDraft("One **bold** end.\n");
		await act(async () => draft.select("**bold**"));
		await draft.run(({ alternatives }) => alternatives.open());
		const { targets, shownAs } = draft.use().alternatives;
		expect(targets?.ranges.word).toEqual({ from: 4, to: 12 });
		expect(shownAs("**bold**", { id: "passage", location: 4, length: 8 })).toBe(
			"**bold**",
		);
	});
});

describe("wordings where a scope has no passage", () => {
	async function openIn(mode: string, markdown: string) {
		if (mode === "Rich") return openRich(markdown);
		const draft = await openDraft(markdown);
		const select = (words: string | { at: number }) =>
			act(async () => {
				if (typeof words === "string") draft.select(words);
				else draft.view().dispatch({ selection: { anchor: words.at } });
			});
		return { ...draft, select };
	}

	const SAID = 'She said "hello world" softly.\n';
	const QUOTE = "> First line.\n> Second line.\n";
	it.each([
		["Rich", "after a full stop", 'She said "hello world".\n', { at: 23 }],
		["Markdown", "after a full stop", "She left.\n", { at: 9 }],
		["Markdown", "on a space", "One.  Two.\n", { at: 5 }],
		["Rich", "on words after a quote mark", SAID, '"hello world"'],
		["Markdown", "on words after a quote mark", SAID, '"hello world"'],
		["Markdown", "on a bold word", "It was **big** house.\n", "**big**"],
		["Rich", "in a quote of two lines", QUOTE, { at: 4 }],
	])("in %s, adds a wording and one more while it shows, %s", async (mode, _, markdown, selected) => {
		const draft = await openIn(mode, markdown);
		await draft.select(selected);
		await draft.run(({ alternatives }) => alternatives.open());
		const add = (text: string) =>
			draft.run(({ alternatives }) => {
				const { targets } = alternatives;
				const range = targets?.ranges[targets.initial];
				if (!targets || !range) throw new Error("There is nothing to compare");
				return alternatives.add(text, targets.initial, range);
			});
		const wordings = () => draft.use().alternatives.writing().alternatives;
		const { targets } = draft.use().alternatives;
		expect(Object.values(targets?.ranges ?? {})).not.toContain(undefined);
		await add("Better");
		const [group] = wordings();
		await draft.run(({ alternatives }) =>
			alternatives.show(group?.candidates[1]?.id ?? "", group?.id ?? ""),
		);
		await add("Best");
		const [first, ...others] = wordings();
		expect(others).toEqual([]);
		expect(first?.candidates.slice(1).map(({ text }) => text)).toEqual([
			"Better",
			"Best",
		]);
	});

	it("adds a wording to a passage from the Lab while another shows", async () => {
		const draft = await openDraft("Hello world.\n");
		await draft.run(({ alternatives }) =>
			alternatives.openAt({ from: 0, to: 5 }, "word"),
		);
		await draft.run(({ alternatives }) =>
			alternatives.add("Hi", "word", { from: 0, to: 5 }),
		);
		const [group] = draft.use().alternatives.writing().alternatives;
		await draft.run(({ alternatives }) =>
			alternatives.show(group?.candidates[1]?.id ?? "", group?.id ?? ""),
		);
		await draft.run(({ alternatives }) =>
			alternatives.add("Hey", "word", { from: 0, to: 2 }),
		);
		const [now] = draft.use().alternatives.writing().alternatives;
		expect(now?.candidates.map(({ text }) => text)).toEqual([
			"Hello",
			"Hi",
			"Hey",
		]);
	});
});

describe("a wording shown in place", () => {
	const FIRST = "It was a big house. The end.\n";
	const LATER = "It was a big house. The end. Another device wrote this.\n";

	const WORDINGS: WritingState = {
		version: 1,
		ghosts: [],
		alternatives: [
			{
				id: "passage",
				scope: "word",
				location: FIRST.indexOf("big"),
				length: 3,
				candidates: [
					{ id: "big", text: "big", author: "human" },
					{ id: "huge", text: "huge", author: "human" },
				],
				activeId: "big",
				detached: false,
			},
		],
	};

	async function previewHuge(wordings = WORDINGS) {
		const draft = await openDraft(FIRST, wordings);
		await draft.run(({ alternatives }) => alternatives.show("huge", "passage"));
		expect(draft.canonical()).toContain("a huge house");
		return draft;
	}

	it("is recorded when it is kept", async () => {
		const draft = await previewHuge();
		await draft.run(({ alternatives }) => alternatives.keep());
		expect(draft.recorded()).toBe("It was a huge house. The end.\n");
	});

	it("keeps the first wording when another is added", async () => {
		const draft = await previewHuge();
		const from = FIRST.indexOf("big");
		await draft.run(({ alternatives }) =>
			alternatives.add("vast", "word", { from, to: from + "huge".length }),
		);
		const [group] = draft.use().alternatives.writing().alternatives;
		expect(group?.candidates.map(({ text }) => text)).toEqual([
			"big",
			"huge",
			"vast",
		]);
	});

	it("keeps text typed while it is being kept", async () => {
		const draft = await previewHuge();
		await draft.run(({ alternatives }) => {
			const kept = alternatives.keep();
			const end = draft.typed().trimEnd().length;
			draft.type(end, end, " More.");
			return kept;
		});
		expect(draft.canonical()).toBe("It was a huge house. The end. More.\n");
		expect(draft.use().alternatives.writing().alternatives[0]?.detached).toBe(
			false,
		);
	});

	it.each([
		["One _slanted_ and tilted end.\n", "_tilted_ and ", ""],
		["One _slanted_ tilted end.\n", "_tilted_ ", ""],
		["One _slanted_ end.\n", "_tilted_ ", "tilted"],
	])("lets go of a wording in %j when %j became %j", async (markdown, from, to) => {
		const draft = await openDraft(markdown);
		await act(async () => draft.select("slanted"));
		await draft.run(({ alternatives }) => {
			const targets = alternatives.open();
			if (!targets?.ranges.word) throw new Error("There is no word");
			return alternatives.add("tilted", "word", targets.ranges.word);
		});
		const [group] = draft.use().alternatives.writing().alternatives;
		await draft.run(({ alternatives }) =>
			alternatives.show(group?.candidates[1]?.id ?? "", group?.id ?? ""),
		);
		const at = draft.typed().indexOf(from);
		await act(async () => draft.type(at, at + from.length, to));
		const live = draft.canonical();
		await draft.run(({ alternatives }) => alternatives.keep());
		expect(draft.canonical()).toBe(live);
		expect(draft.use().alternatives.writing().alternatives[0]?.detached).toBe(
			true,
		);
	});

	it.each([
		["kept", "It was a huge house. The end. Another device wrote this.\n"],
		["put back", LATER],
		["chosen again as it was", LATER],
	])("keeps newer text from another device when it is %s", async (how, text) => {
		const draft = await previewHuge();
		await draft.receive(LATER);
		await draft.run(async ({ alternatives }) => {
			if (how === "put back") return alternatives.restore();
			if (how !== "kept") alternatives.show("big", "passage");
			await alternatives.keep();
		});
		expect(draft.canonical()).toBe(text);
	});

	it.each([
		"put back",
		"chosen again as it was",
	])("shows the newer head, not the text under it, when it is %s", async (how) => {
		const draft = await previewHuge();
		const { history } = draft.use();
		vi.spyOn(history, "getHeadNodeId").mockReturnValue("newer");
		vi.spyOn(history, "materializeAt").mockReturnValue(LATER);
		await draft.run(async ({ alternatives }) => {
			if (how === "put back") return alternatives.restore();
			alternatives.show("big", "passage");
			await alternatives.keep();
		});
		expect(draft.canonical()).toBe(LATER);
	});

	it("adds nothing when another device changed the passage", async () => {
		const draft = await previewHuge();
		const changed = "It was one cabin. The end.\n";
		await draft.receive(changed);
		const from = FIRST.indexOf("big");
		await draft.run(({ alternatives }) =>
			alternatives.add("vast", "word", { from, to: from + "huge".length }),
		);
		const { alternatives } = draft.use().alternatives.writing();
		expect(alternatives.filter(({ detached }) => !detached)).toEqual([]);
	});

	const BIG = { id: "big", text: "big", author: "human" as const };
	const HUGE = { id: "huge", text: "huge", author: "human" as const };
	const VAST = { id: "vast", text: "vast", author: "human" as const };

	function wordingsIn(
		text: string,
		groups: Record<string, WritingState["alternatives"][0]["candidates"]>,
	): WritingState {
		return {
			version: 1,
			ghosts: [{ id: "end", location: text.indexOf("The end."), length: 8 }],
			alternatives: Object.entries(groups).map(([id, candidates]) => {
				const [first] = candidates;
				if (!first) throw new Error("There are no wordings");
				return {
					id,
					scope: "word",
					location: text.indexOf(first.text),
					length: first.text.length,
					candidates,
					activeId: first.id,
					detached: false,
				};
			}),
		};
	}

	async function keepOver(newer: WritingState, text: string, typed: string) {
		const draft = await previewHuge(
			wordingsIn(FIRST, { passage: [BIG, HUGE, VAST] }),
		);
		const end = draft.typed().trimEnd().length;
		if (typed) await act(async () => draft.type(end, end, typed));
		const { history } = draft.use();
		Object.assign(history, {
			nodes: [
				nodeOf("newer", null, {
					snapshot: text,
					writing: JSON.stringify(newer),
				}),
			],
			getHeadNodeId: () => "newer",
			materializeAt: () => text,
		});
		const saved = vi.spyOn(history, "commitWriting");
		await draft.run(({ alternatives }) => alternatives.keep());
		const [state, markdown] = saved.mock.calls[0] ?? [];
		const written: WritingState | null = state ? JSON.parse(state) : null;
		return {
			state: written,
			text: markdown ?? draft.canonical(),
		};
	}

	const TINY = { id: "tiny", text: "tiny", author: "human" as const };
	const HOUSE = { id: "house", text: "house", author: "human" as const };
	const HOME = { id: "home", text: "home", author: "human" as const };
	it.each([
		[
			"added a wording",
			FIRST,
			{ passage: [BIG, HUGE, VAST, TINY] },
			[BIG, HUGE, VAST, TINY],
		],
		["removed a wording", FIRST, { passage: [BIG, HUGE] }, [BIG, HUGE]],
		[
			"added the same wording",
			FIRST,
			{ passage: [BIG, { ...HUGE, id: "other" }] },
			[BIG, { ...HUGE, id: "other" }],
		],
		[
			"added wordings elsewhere",
			FIRST,
			{ passage: [BIG, HUGE], next: [HOUSE, HOME] },
			[BIG, HUGE],
		],
	])("keeps a wording while text is typed after another device %s", async (_, before, groups, candidates) => {
		const newer = wordingsIn(before, groups);
		const { state, text } = await keepOver(newer, before, " More.");
		expect(text).toBe("It was a huge house. The end. More.\n");
		const place = ({
			location,
			length,
		}: {
			location: number;
			length: number;
		}) => text.slice(location, location + length);
		expect(state?.ghosts.map(place)).toEqual(["The end."]);
		const live = state?.alternatives.filter(({ detached }) => !detached) ?? [];
		expect(live.map(place).sort()).toEqual(
			"next" in groups ? ["house", "huge"] : ["huge"],
		);
		const kept = live.find(({ id }) => id === "passage");
		expect(kept?.candidates).toEqual(candidates);
		expect(kept?.activeId).toBe(candidates[1]?.id);
	});

	it.each([
		`Preface.\n\n${FIRST}`,
		"Preface.\n\nIt was a vast house. The end.\n",
	])("records nothing over another device's text %j when the writer typed too", async (theirs) => {
		toast.mockClear();
		const first = theirs.includes("vast") ? VAST : BIG;
		const { state, text } = await keepOver(
			wordingsIn(theirs, { passage: [first, HUGE] }),
			theirs,
			" More.",
		);
		expect(state).toBeNull();
		expect(text).toBe("It was a huge house. The end. More.\n");
		expect(toast).toHaveBeenCalledWith(
			expect.stringContaining("the wording was not kept"),
			"info",
		);
	});

	it.each([
		"",
		" More.",
	])("does not bring back wordings that another device removed, with %j typed", async (typed) => {
		const { state } = await keepOver(wordingsIn(FIRST, {}), FIRST, typed);
		expect(state).toBeNull();
	});

	it("says so when it is not kept because the writer went to Preview", async () => {
		const draft = await previewHuge();
		toast.mockClear();
		let kept: Promise<void> | undefined;
		await act(async () => {
			kept = draft.use().alternatives.keep();
			await draft.switchTo("preview");
		});
		await act(async () => await kept);
		expect(draft.recorded()).toBe(FIRST);
		expect(toast).toHaveBeenCalledWith(
			expect.stringContaining("the wording was not kept"),
			"info",
		);
	});

	it("stays in the panel when another device moved its passage", async () => {
		const draft = await openDraft(FIRST);
		await act(async () => draft.select("big"));
		await draft.run(({ alternatives }) => alternatives.open());
		await draft.receive(`Preface.\n\n${FIRST}`);
		const range = draft.use().alternatives.targets?.ranges.word;
		if (!range) throw new Error("There is no word to compare");
		await draft.run(({ alternatives }) =>
			alternatives.add("huge", "word", range),
		);
		const { targets, writing } = draft.use().alternatives;
		const [group] = writing().alternatives;
		expect(group?.location).toBe(`Preface.\n\n${FIRST}`.indexOf("big"));
		expect(targets?.ranges.word?.from).toBe(group?.location);
	});

	it("adds nothing in the panel when another device changed its passage", async () => {
		const draft = await openDraft(FIRST, WORDINGS);
		const from = FIRST.indexOf("big");
		await act(async () => draft.select("big"));
		await draft.run(({ alternatives }) => alternatives.open());
		await draft.receive("It was one cabin. The end.\n");
		await draft.run(({ alternatives }) =>
			alternatives.add("vast", "word", { from, to: from + "big".length }),
		);
		const { alternatives } = draft.use().alternatives.writing();
		expect(alternatives.filter(({ detached }) => !detached)).toEqual([]);
	});

	it.each([
		["shows its wordings", false],
		["stays closed", true],
	])("%s in the panel after a kept wording changes the article", async (_, isClosed) => {
		const [group] = WORDINGS.alternatives;
		if (!group) throw new Error("There are no wordings");
		const enormous = {
			id: "enormous",
			text: "enormous",
			author: "human" as const,
		};
		const draft = await openDraft(FIRST, {
			...WORDINGS,
			alternatives: [{ ...group, candidates: [BIG, enormous] }],
		});
		await act(async () => draft.select("big"));
		await draft.run(({ alternatives }) => alternatives.open());
		await draft.run(({ alternatives }) =>
			alternatives.show("enormous", "passage"),
		);
		await draft.run(({ alternatives }) =>
			isClosed ? alternatives.close() : alternatives.keep(),
		);
		await vi.waitFor(() =>
			expect(draft.recorded()).toBe("It was an enormous house. The end.\n"),
		);
		const from = "It was an ".length;
		expect(draft.use().alternatives.targets?.ranges.word).toEqual(
			isClosed ? undefined : { from, to: from + "enormous".length },
		);
	});

	it("is not kept over a passage another device changed", async () => {
		const draft = await previewHuge();
		const changed = FIRST.replace("big", "biggest");
		await draft.receive(changed);
		await draft.run(({ alternatives }) => alternatives.keep());
		expect(draft.canonical()).toBe(changed);
	});
});
