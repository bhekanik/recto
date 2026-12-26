import type { EditorView } from "@codemirror/view";
import { getFunctionName } from "convex/server";
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "@/lib/editor/codemirror/editor";
import { computePatch, encodePatch } from "@/lib/history/patch";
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
const auth = { getToken: async () => "token", isSignedIn: true };
vi.mock("convex/react", () => ({
	useMutation: (mutation: never) =>
		getFunctionName(mutation) === "ai/runs:acknowledge"
			? acknowledge
			: unanswered,
	useAction: () => unanswered,
	useConvex: () => convex,
	useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
	useQuery: () => undefined,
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
vi.mock("@clerk/nextjs", () => ({
	useAuth: () => auth,
}));
vi.mock("@/lib/review/use-access-query", () => ({
	useAccessQuery: () => comments,
}));

const { useDocumentHistory } = await import(
	"@/lib/history/use-document-history"
);
const { useAlternatives } = await import("@/lib/writing/use-alternatives");
const { useWritingActions } = await import("@/lib/writing/use-writing-actions");
const { useOverflowMoves } = await import("@/lib/overflow/use-overflow-moves");
const { useAiFeatures } = await import("./use-ai-features");
const { useCommentHighlights } = await import("./use-comment-highlights");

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

async function openDraft(first: string, writing?: WritingState) {
	let activeMode: Mode = "raw";
	const editor = createRef<CodeMirrorEditorHandle>();
	const getEditorHandle = () => editor.current;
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
	const getActiveMarkdown = () => editor.current?.getCanonicalMarkdown() ?? "";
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
		return createElement(CodeMirrorEditor, {
			ref: editor,
			vimEnabled: false,
			onChange: () => draft?.history.recordChange(),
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
		handle: getEditorHandle,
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

	async function previewHuge() {
		const draft = await openDraft(FIRST, WORDINGS);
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

	it("keeps what another device left out and added while text is typed", async () => {
		const draft = await previewHuge();
		const [group] = WORDINGS.alternatives;
		if (!group) throw new Error("There are no wordings");
		const end = draft.typed().trimEnd().length;
		await act(async () => draft.type(end, end, " More."));
		const { history } = draft.use();
		const vast = { id: "vast", text: "vast", author: "human" as const };
		const newer: WritingState = {
			...WORDINGS,
			ghosts: [{ id: "end", location: FIRST.indexOf("The end."), length: 8 }],
			alternatives: [{ ...group, candidates: [...group.candidates, vast] }],
		};
		Object.assign(history, {
			nodes: [
				nodeOf("newer", null, {
					snapshot: FIRST,
					writing: JSON.stringify(newer),
				}),
			],
			getHeadNodeId: () => "newer",
			materializeAt: () => FIRST,
		});
		const saved = vi.spyOn(history, "commitWriting");
		await draft.run(({ alternatives }) => alternatives.keep());
		const text = draft.canonical();
		expect(text).toBe("It was a huge house. The end. More.\n");
		const state: WritingState = JSON.parse(saved.mock.calls[0]?.[0] ?? "null");
		expect(
			state.ghosts.map((at) =>
				text.slice(at.location, at.location + at.length),
			),
		).toEqual(["The end."]);
		expect(state.alternatives).toHaveLength(1);
		expect(state.alternatives[0]).toMatchObject({
			activeId: "huge",
			detached: false,
			candidates: [...group.candidates, vast],
		});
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

	it("is not kept over a passage another device changed", async () => {
		const draft = await previewHuge();
		const changed = FIRST.replace("big", "biggest");
		await draft.receive(changed);
		await draft.run(({ alternatives }) => alternatives.keep());
		expect(draft.canonical()).toBe(changed);
	});
});
