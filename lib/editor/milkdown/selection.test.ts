import { AllSelection, TextSelection } from "@milkdown/prose/state";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { applyTransform } from "@/lib/ai/apply-transform";
import { insideMarks } from "@/lib/markdown/cut-marks";
import { useCommentHighlights } from "@/lib/studio/use-comment-highlights";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";
import { adding, choosing } from "@/lib/writing/edits";
import { emptyWritingState } from "@/lib/writing/state";
import { MilkdownEditor, type MilkdownEditorHandle } from ".";

vi.mock("@/lib/review/use-access-query", () => ({
	useAccessQuery: () => ({ data: [], error: null }),
}));

let root: Root | null = null;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	document.body.replaceChildren();
});

async function open() {
	const ref = createRef<MilkdownEditorHandle>();
	root = createRoot(document.body.appendChild(document.createElement("div")));
	act(() => root?.render(createElement(MilkdownEditor, { ref })));
	await vi.waitFor(() =>
		act(async () => expect(ref.current?.getPmView()).toBeTruthy()),
	);
	const handle = ref.current;
	const view = handle?.getPmView();
	if (!handle || !view) throw new Error("The editor is not open");
	const show = (markdown: string) =>
		act(() => handle.seed(markdown, { programmatic: true }));
	const placeOf = (character: string) => {
		let place = -1;
		view.state.doc.descendants(({ text = "" }, at) => {
			if (text.includes(character)) place = at + text.indexOf(character);
		});
		expect(place).toBeGreaterThan(0);
		return place;
	};
	const charactersOn = () => {
		const characters: { at: number; shown: string }[] = [];
		view.state.doc.descendants(({ text = "", marks }, at) => {
			const around = marks
				.map(({ type, attrs }) => `${type.name} ${attrs.href ?? ""}`)
				.sort()
				.join();
			for (const [index, character] of text.split("").entries())
				if (character.trim())
					characters.push({ at: at + index, shown: `${character} ${around}` });
		});
		return characters;
	};
	return { handle, show, placeOf, charactersOn };
}

const MARKED = [
	["a list item", "- one ⟦two⟧\n- two\n"],
	["a later list item", "- one two\n- ⟦two⟧\n"],
	["words over two list items", "- one ⟦two\n- three⟧ four\n"],
	["a quote", "> one ⟦two⟧\n\n> two\n"],
	["a heading", "# First ⟦Title⟧\n\n# Title\n"],
	["part of a link", "[s⟦ame⟧](https://x.example) [ame](https://x.example)\n"],
	["a whole link", "Go ⟦[home](https://x.example)⟧ now.\n"],
	[
		"part of a reference link",
		"A [ref ⟦link⟧][id].\n\n[id]: https://x.example\n",
	],
	[
		"a whole reference link",
		"A ⟦[ref link][id]⟧.\n\n[id]: https://x.example\n",
	],
	["a table cell", "| a | b |\n| - | - |\n| one two | ⟦two⟧ |\n"],
	[
		"words over two table cells",
		"| a | b |\n| - | - |\n| one ⟦two | th⟧ree |\n",
	],
	["code", "```js\njs two\n⟦two⟧\n```\n"],
	["inline code", "The `max_⟦retry⟧_count` and retry.\n"],
	["part of a bold word", "First sis here. **the⟦sis⟧** end.\n"],
	["a whole bold word", "First bold here. ⟦**bold**⟧ end.\n"],
	["a mark that starts inside", "One ⟦two **three⟧ four** five.\n"],
	["a mark that ends inside", "One **two ⟦three** four⟧ five.\n"],
	["marks that start and end inside", "One ⟦**two** and _three_⟧ five.\n"],
	["escaped letters", "Set max⟦\\_retry⟧\\_count and retry.\n"],
	["text after an escaped backslash", "Path a\\\\⟦b⟧ and b.\n"],
	["an escaped backslash", "Path a⟦\\\\⟧b and b.\n"],
	["the first of two escaped backslashes", "Two ⟦\\\\⟧\\\\ slashes.\n"],
	["the last of two escaped backslashes", "Two \\\\⟦\\\\⟧ slashes.\n"],
	["text after a backslash in code", "Use `a\\\\b\\_⟦c⟧` and c.\n"],
	["a backtick in code", "Press `` a ⟦`⟧ b `` now.\n"],
	["a backtick at the start of code", "Press `` ⟦`a⟧ b `` now.\n"],
	[
		"an image beside a character written as an entity",
		"`&#xE000;` A ⟦![cat](https://x.example/cat.png) b⟧ and b.\n",
	],
	["an image", "A ⟦![cat](https://x.example/cat.png)⟧ b.\n"],
	["repeated words", "the cat and ⟦the cat⟧ and the cat\n"],
	["repeated paragraphs", "Same.\n\n⟦Same.⟧\n\nSame.\n"],
	["text after an entity", "R&amp;D ⟦and⟧ and.\n"],
	[
		"words that end in a heading with a line under it",
		"One ⟦two\n\nThree⟧ four\n===\n",
	],
] as const;

it.each(
	MARKED.flatMap(([name, marked]) => [
		[name, marked, "forwards"] as const,
		[name, marked, "backwards"] as const,
	]),
)("gives the range of %s in %j selected %s", async (_, marked, direction) => {
	const { handle, show, placeOf } = await open();
	show(marked);
	const start = placeOf("⟦");
	const end = placeOf("⟧") - 1;
	show(marked.replace(/[⟦⟧]/g, ""));
	const [anchor, head] = direction === "forwards" ? [start, end] : [end, start];
	act(() => handle.importCaret({ offset: head, anchor, head }));
	expect(handle.getMarkdownSelection?.()).toEqual({
		from: marked.indexOf("⟦"),
		to: marked.indexOf("⟧") - 1,
	});
});

it.each([
	["keeps the indentation of code", "```\na\n  b\n```\n", "  b", "  b"],
	["leaves out the spaces around words", "One two three.\n", " two ", "two"],
])("%s", async (_, markdown, words, selected) => {
	const { handle, show, placeOf } = await open();
	show(markdown);
	const from = placeOf(words);
	act(() =>
		handle.importCaret({
			offset: from,
			anchor: from,
			head: from + words.length,
		}),
	);
	const range = handle.getMarkdownSelection?.();
	expect(range ? markdown.slice(range.from, range.to) : null).toBe(selected);
});

it("gives no range when only the space between two words is selected", async () => {
	const { handle, show, placeOf } = await open();
	show("Alpha beta gamma.\n");
	const at = placeOf(" beta");
	act(() => handle.importCaret({ offset: at, anchor: at, head: at + 1 }));
	expect(handle.getMarkdownSelection?.()).toBeNull();
});

it("finds the caret after a private-use character that the draft holds", async () => {
	const markdown = "First \uE000\uE002 word and target.\n";
	const { handle, show, placeOf } = await open();
	show(markdown);
	const offset = placeOf("target");
	act(() => handle.importCaret({ offset, anchor: offset, head: offset }));
	expect(handle.getMarkdownCaret?.()).toBe(markdown.indexOf("target"));
	act(() => handle.importMarkdownCaret?.(markdown, markdown.indexOf("word")));
	expect(handle.exportCaret().head).toBe(placeOf("word"));
});

it.each([
	"One &amp; target.\n",
	"Before &#xE000; and target.\n",
	"* One &copy; __two__\n* target.\n",
])("finds the caret after text that is written another way in %j", async (markdown) => {
	const { handle, show, placeOf } = await open();
	show(markdown);
	const offset = placeOf("target");
	act(() => handle.importCaret({ offset, anchor: offset, head: offset }));
	expect(handle.getMarkdownCaret?.()).toBe(markdown.indexOf("target"));
});

it.each([
	["One &amp; two.\n", "&", "&amp;"],
	["R&amp;D is great.\n", "&", "&amp;"],
	["One &amp;\n", "&", "&amp;"],
	["A \\\\\\* b.\n", "\\", "\\\\"],
	["A **\\\\**b.\n", "\\", "\\\\"],
	["A &#x5C;*b*.\n", "\\", "&#x5C;"],
	["* One &copy; \\\\_b_ __two__\n", "\\", "\\\\"],
])("keeps the character before the caret whole in %j", async (markdown, character, written) => {
	const { handle, show, placeOf } = await open();
	show(markdown);
	const offset = placeOf(character) + 1;
	act(() => handle.importCaret({ offset, anchor: offset, head: offset }));
	expect(handle.getMarkdownCaret?.()).toBe(
		markdown.indexOf(written) + written.length,
	);
});

it.each([
	["a whole code block", "```js\nconst a = 1;\n```\n\nEnd.\n", "const a = 1;"],
	["the whole draft", "# Heading\n\nBody text.\n", null],
])("takes out %s", async (_, markdown, words) => {
	const { handle, show, placeOf } = await open();
	show(markdown);
	const view = handle.getPmView();
	if (!view) throw new Error("The editor is not open");
	const { doc, tr } = view.state;
	const from = words ? placeOf(words) : 0;
	const selection = words
		? TextSelection.create(doc, from, from + words.length)
		: new AllSelection(doc);
	act(() => view.dispatch(tr.setSelection(selection)));
	const taken = handle.captureAiSelection?.();
	expect(taken?.markdown).toContain(words ?? "# Heading\n\nBody text.");
	expect(taken?.replace("")?.trim()).toBe(words ? "```js\n```\n\nEnd." : "");
});

it("comments on part of a bold word, not on the same letters elsewhere", async () => {
	const markdown = `First sis here. ${"filler ".repeat(40)}**thesis** end.\n`;
	const { handle, show, placeOf } = await open();
	show(markdown);
	const from = placeOf("thesis") + "the".length;
	act(() => handle.importCaret({ offset: from, anchor: from, head: from + 3 }));
	let comments: ReturnType<typeof useCommentHighlights> | undefined;
	function Host() {
		comments = useCommentHighlights({
			activeDocId: "draft" as Id<"documents">,
			workspace: { activePaneId: "pane" } as WorkspaceState,
			registry: {
				getPrimaryHandle: () => handle,
			} as unknown as DocumentModelRegistry,
			activeMode: "rich",
			canComment: true,
			getActiveMarkdown: () => markdown,
			syncedMarkdown: markdown,
			openComments: () => {},
		});
		return null;
	}
	const panel = createRoot(document.createElement("div"));
	act(() => panel.render(createElement(Host)));
	act(() => comments?.summonAddComment());
	expect(comments?.commentDraft?.anchor).toMatchObject({
		quote: "sis",
		offsetHint: markdown.indexOf("sis** end"),
	});
	act(() => panel.unmount());
});

const WORDS = ["one", "two", "three", "a_b", "x*y", "c.", "(d)", "é", "&"];
const CODE = ["`a\\\\b c`", "`d e`", "`` f`g h ``", "`` `i` ``"];
const NEW_TEXTS = ["new text", "new", "(new)", "new."];

function randomFrom(seed: number) {
	let state = seed;
	return (limit: number) => {
		state = (Math.imul(state, 1103515245) + 12345) >>> 0;
		return (state >>> 8) % limit;
	};
}

function randomDraft(random: (limit: number) => number): string {
	const pick = (texts: readonly string[]) => texts[random(texts.length)] ?? "";
	const words = () =>
		Array.from({ length: 1 + random(3) }, () => pick(WORDS))
			.join(" ")
			.replace(/[_*&]/g, "\\$&");
	const inline = (depth: number, used: string): string =>
		Array.from({ length: 1 + random(4) }, () => {
			const kind = depth === 0 ? 0 : random(8);
			const mark = ["", "", "**", "_", "~~", "[", "`", ""][kind] ?? "";
			if (!mark || used.includes(mark)) return words();
			if (mark === "`") return pick(CODE);
			const inner = inline(depth - 1, used + mark);
			return mark === "["
				? `[${inner}](https://x.example/${random(3)})`
				: mark + inner + mark;
		}).join(" ");
	const lead = ["", "", "# ", "> ", "- "];
	return `${Array.from(
		{ length: 1 + random(4) },
		() => pick(lead) + inline(3, ""),
	).join("\n\n")}\n`;
}

type Command = (
	markdown: string,
	range: { from: number; to: number },
	text: string,
) => string | null;

const rewrite: Command = (markdown, range, text) => {
	try {
		return applyTransform(markdown, range, text);
	} catch {
		return null;
	}
};

const chooseWording: Command = (markdown, { from, to }, text) => {
	let id = 0;
	const state = adding(
		emptyWritingState(),
		text,
		"human",
		"sentence",
		from,
		to,
		markdown,
		() => `id${++id}`,
	);
	const group = state?.alternatives[0];
	const wording = group?.candidates.at(-1);
	if (!state || !group || !wording) return null;
	const chosen = choosing(state, wording.id, group.id, markdown);
	const now = chosen?.state.alternatives[0];
	expect(now?.detached ?? false).toBe(false);
	return chosen?.markdown ?? null;
};

const chooseWordingInside: Command = (markdown, range, text) =>
	chooseWording(markdown, insideMarks(markdown, range), text);

it.each(
	[1, 2, 3, 4].flatMap((seed) => [
		["a rewrite", seed, rewrite] as const,
		["a wording", seed, chooseWording] as const,
		["a wording inside the marks", seed, chooseWordingInside] as const,
	]),
)("changes only the selected words with %s (seed %i)", async (_, seed, command) => {
	const random = randomFrom(seed);
	const { handle, show, charactersOn } = await open();
	let refused = 0;
	for (let round = 0; round < 60; round++) {
		show(randomDraft(random));
		const markdown = handle.getCanonicalMarkdown();
		const shown = charactersOn();
		const start = random(shown.length);
		const end = start + random(Math.min(24, shown.length - start));
		const [first, last] = [shown[start], shown[end]];
		if (!first || !last) throw new Error("The draft is empty");
		act(() =>
			handle.importCaret({
				offset: first.at,
				anchor: first.at,
				head: last.at + 1,
			}),
		);
		const range = handle.getMarkdownSelection?.();
		const text = NEW_TEXTS[random(NEW_TEXTS.length)] ?? "";
		const written = range && command(markdown, range, text);
		if (!written) {
			refused++;
			continue;
		}
		show(written);
		const now = charactersOn().map(({ shown }) => shown);
		const before = shown.slice(0, start).map(({ shown }) => shown);
		const after = shown.slice(end + 1).map(({ shown }) => shown);
		const cause = JSON.stringify({ markdown, range, written });
		expect(now.slice(0, before.length), cause).toEqual(before);
		expect(now.slice(now.length - after.length), cause).toEqual(after);
		expect(
			now
				.slice(before.length, now.length - after.length)
				.map((character) => character[0])
				.join(""),
			cause,
		).toBe(text.replace(/\s/g, ""));
	}
	expect(refused).toBeLessThan(10);
});
