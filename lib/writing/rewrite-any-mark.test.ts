import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

import { CodeMirrorEditor } from "@/lib/editor/codemirror/editor";
import type { EditorHandle } from "@/lib/editor/handle";
import { MilkdownEditor } from "@/lib/editor/milkdown";
import { normalizeMarkdown } from "@/lib/markdown";
import type { Issue } from "@/lib/proofing/types";
import type { Rewrites } from "./rewrites";

const askAssist = vi.fn();
vi.mock("convex/react", () => ({
	useAction: () => askAssist,
	useConvex: () => ({ query: async () => null }),
	useMutation: () => async () => ({ acknowledged: true }),
}));
vi.mock("@/lib/ui/toast", () => ({ toast: vi.fn() }));

const { useLab } = await import("./use-lab");

const DRAFTS = 40;
const DEFINITIONS =
	"\n\n[1]: https://example.com/a/very/long/path\n\n[guide]: https://a.b\n\n[^1]: A note.\n";
const SENTENCES = [
	"It has various forms.",
	"It has various forms.",
	"See [the long page][1] for various forms.",
	"See [guide][] and [various](https://a.b/c) things.",
	"Read [guide] in **various bold** ways.",
	"A <https://a.b> address in _various_ places.",
	"Run `cmd` with various flags[^1].",
	"A ![cat](https://a.b/c.png) with various hats.",
	"Mind various things.<!--flag: Check this. Now.-->",
	"Use snake_case in ~10 various places.",
	"Nothing is marked here.",
	"Keep [this link][1] as it is.",
];

const TIDY: Record<string, string> = {
	"A <https://a.b> address in _various_ places.":
		"A [https://a.b](https://a.b) address in _various_ places.",
	"Use snake_case in ~10 various places.":
		"Use snake\\_case in \\~10 various places.",
};

function random(seed: number) {
	let state = seed;
	const next = () => {
		state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
		return state / 4_294_967_296;
	};
	return <T>(items: readonly T[]): T => {
		const item = items[Math.floor(next() * items.length)];
		if (item === undefined) throw new Error("nothing to pick");
		return item;
	};
}
type Pick = ReturnType<typeof random>;

function writeDraft(pick: Pick, isTidy: boolean) {
	let markdown = "";
	const written: string[] = [];
	const add = (count: number) => {
		for (let index = 0; index < count; index++) {
			if (index) markdown += " ";
			const sentence = pick(SENTENCES);
			const text = isTidy ? (TIDY[sentence] ?? sentence) : sentence;
			markdown += text;
			written.push(text);
		}
	};
	for (let block = 0; block < 6; block++) {
		if (block) markdown += "\n\n";
		const kind = pick(["paragraph", "list", "table", "quote", "heading"]);
		if (kind === "table") {
			markdown += "| A | B |\n| - | - |\n| ";
			add(1);
			markdown += " | ";
			add(2);
			markdown += " |";
		} else if (kind === "list") {
			markdown += "- ";
			add(2);
			markdown += "\n- ";
			add(1);
		} else {
			markdown += { paragraph: "", quote: "> ", heading: "## " }[kind];
			add(kind === "heading" ? 1 : 3);
		}
	}
	markdown += DEFINITIONS;
	if (isTidy) markdown = normalizeMarkdown(markdown);
	let at = 0;
	const sentences = written.map((text) => {
		const from = markdown.indexOf(text, at);
		if (from === -1) throw new Error(`lost ${text}`);
		at = from + text.length;
		return { from, to: at };
	});
	return { markdown, sentences };
}

async function mount(isRich: boolean, markdown: string) {
	const ref = createRef<EditorHandle>();
	const lab: { current: ReturnType<typeof useLab> | null } = { current: null };
	const stored = { markdown: "" };
	const commitWriting = vi.fn((_: string, next: string) => {
		stored.markdown = next;
	});
	const args = {
		registry: { getPrimaryHandle: () => ref.current },
		activeDocId: "document",
		activePaneId: "pane",
		activeMode: isRich ? "rich" : "raw",
		enabled: true,
		projectionGeneration: "shown",
		getController: () => ({
			getHeadNodeId: () => "node",
			getRecordedText: () => stored.markdown,
			hasPendingDraft: () => false,
			hasPendingWrites: false,
			hasQueuedWrites: () => false,
			nodes: [],
			materializeAt: () => stored.markdown,
			commitWriting,
		}),
		alternatives: { keep: async () => {}, targets: null },
	} as unknown as Parameters<typeof useLab>[0];
	const Harness = () => {
		lab.current = useLab(args);
		return isRich
			? createElement(MilkdownEditor, { ref: ref as never })
			: createElement(CodeMirrorEditor, {
					ref: ref as never,
					vimEnabled: false,
				});
	};
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	await act(async () => root.render(createElement(Harness)));
	const handle = ref.current;
	if (!handle || !lab.current) throw new Error("no editor");
	act(() => handle.seed(markdown));
	stored.markdown = handle.getCanonicalMarkdown();
	return { handle, lab: lab.current, commitWriting, root };
}

function markAll({ checks }: EditorHandle, count: number): Issue[] {
	const source = checks?.read();
	if (!source) throw new Error("no source");
	const issues = [...source.markdown.matchAll(/various/g)].slice(0, count).map(
		({ index }): Issue => ({
			id: String(index),
			key: String(index),
			rule: "test",
			category: "weasel",
			message: "Vague.",
			text: "various",
			from: index,
			to: index + "various".length,
			fixes: [],
		}),
	);
	act(() => {
		source.show(issues);
	});
	return issues;
}

const answersTo = (passage: string) => [
	passage.replace("various", "many"),
	passage.replace("various ", ""),
	passage.replace(/\[[^\]]*\]/, "[page]"),
	"It is plain.",
	`${passage.replace("various", "some")} It is new.`,
	"It has `forms.",
	"- An item",
	"It has <!-- forms.",
	"It has [guide].",
	"It has | cells.",
];

beforeEach(() => {
	// @ts-expect-error React's act environment flag is not in the DOM typings.
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

it.each([
	["Rich", true],
	["Raw", false],
])("changes the clicked sentence or nothing, for any mark and wording in %s", async (_mode, isRich) => {
	let replaced = 0;
	let asked = 0;
	let kept = 0;
	for (let seed = 1; seed <= DRAFTS; seed++) {
		const pick = random(seed);
		const draft = writeDraft(pick, !isRich);
		const { handle, lab, commitWriting, root } = await mount(
			isRich,
			draft.markdown,
		);
		const markdown = handle.getCanonicalMarkdown();
		expect(markdown).toBe(draft.markdown);
		const places = [...markdown.matchAll(/various/g)].map(({ index }) => index);
		const issues = markAll(handle, places.length);
		if (places.length > 0) {
			expect(issues).toHaveLength(places.length);
			const clicked = pick(issues);
			const at = places[issues.indexOf(clicked)] ?? -1;
			const sentence = draft.sentences.find(
				({ from, to }) => from <= at && at < to,
			);
			if (!sentence) throw new Error("no sentence");
			askAssist.mockReset();
			askAssist.mockImplementation(async ({ passage }) => ({
				rewrites: answersTo(passage),
			}));
			const answer: { current: Rewrites | null } = { current: null };
			await act(async () => {
				answer.current = await lab.rewriteIssue(clicked, { isQuiet: true });
			});
			const { from, to } = sentence;
			for (const [sent] of askAssist.mock.calls) {
				asked++;
				expect(sent).toMatchObject({
					passage: markdown.slice(from, to),
					passageFrom: from,
				});
			}
			if (answer.current?.texts.length) {
				const text = pick(answer.current.texts);
				const isEdited = pick([true, false, false]);
				const now = isEdited
					? pick([
							`${SENTENCES[0]}\n\n${markdown}`,
							markdown.replace("It", "He"),
						])
					: markdown;
				if (isEdited) act(() => handle.seed(now));
				const isMade = lab.applyRewrite(answer.current, text);
				expect(isMade).toBe(now === markdown);
				expect(commitWriting).toHaveBeenCalledTimes(isMade ? 1 : 0);
				if (isMade) {
					replaced++;
					const written = commitWriting.mock.calls[0]?.[1] ?? "";
					expect(written).toBe(
						markdown.slice(0, from) + text + markdown.slice(to),
					);
				} else {
					const shown = handle.getCanonicalMarkdown();
					const moved = shown.length - markdown.length;
					const now = [...shown.matchAll(/various/g)];
					const nth = now.findIndex(({ index }) => index === at + moved);
					const marked = markAll(handle, now.length)[nth];
					if (!marked) throw new Error("no mark");
					const passage = markdown.slice(from, to);
					const start = from + moved;
					const isSame = shown.slice(start, to + moved) === passage;
					const known = lab.recallRewrites(marked);
					if (!isSame) expect(known).toBeNull();
					else {
						kept++;
						expect(known).toMatchObject({ passage, from: start });
						if (!known?.texts.includes(text)) throw new Error("no answer");
						expect(lab.applyRewrite(known, text)).toBe(true);
						expect(commitWriting.mock.calls[0]?.[1]).toBe(
							shown.slice(0, start) + text + shown.slice(to + moved),
						);
					}
				}
			}
		}
		act(() => root.unmount());
	}
	expect(asked).toBeGreaterThan(DRAFTS * 0.8);
	expect(replaced).toBeGreaterThan(DRAFTS * 0.4);
	expect(kept).toBeGreaterThan(5);
});
