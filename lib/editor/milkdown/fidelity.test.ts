import type { EditorView } from "prosemirror-view";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { computePatch, encodePatch } from "@/lib/history/patch";
import { normalizeMarkdown } from "@/lib/markdown";
import { CORPUS_CASES } from "@/lib/markdown/corpus/cases";
import { ghosting } from "@/lib/writing/edits";
import { readerMarkdown } from "@/lib/writing/reader";
import { emptyWritingState, ghostRangesFor } from "@/lib/writing/state";
import { MilkdownEditor, type MilkdownEditorHandle } from ".";

const LISTENER_WAIT = 260;

let root: Root | null = null;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	document.body.replaceChildren();
});

const wait = (ms: number) =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});

async function mount(saved?: string, onChange = vi.fn()) {
	const host = document.body.appendChild(document.createElement("div"));
	const ref = createRef<MilkdownEditorHandle>();
	root = createRoot(host);
	act(() => {
		root?.render(createElement(MilkdownEditor, { ref, onChange }));
	});
	const handle = ref.current;
	if (!handle) throw new Error("no handle");
	if (saved !== undefined) handle.seed(saved, { programmatic: true });
	const beforeCreation = handle.getCanonicalMarkdown();
	await vi.waitFor(() => act(async () => expect(view(handle)).toBeTruthy()));
	return { handle, onChange, beforeCreation };
}

function view(handle: MilkdownEditorHandle): EditorView {
	const pmView = handle.getPmView();
	if (!pmView) throw new Error("no view");
	return pmView;
}

function typeAfter(handle: MilkdownEditorHandle, words: string, typed: string) {
	const { state, dispatch } = view(handle);
	let at = -1;
	state.doc.descendants((node, pos) => {
		const index = node.isText ? (node.text ?? "").indexOf(words) : -1;
		if (index >= 0) at = pos + index + words.length;
	});
	if (at < 0) throw new Error(`"${words}" is not on the page`);
	dispatch.call(view(handle), state.tr.insertText(typed, at));
}

const LEGACY = "* one\n\n* two\n\nPlain *old* words.\n\nLast words.\n";

const KEPT = {
	"a scene between two rules":
		"---\n\nAn opening scene.\n\n---\n\nChapter two.\n",
	"a header with a syntax error":
		"---\ntitle: Draft: the second one\nnotes: call Sam\n---\n\nChapter two.\n",
	"a header with comments and its own order":
		"---\n# mine\ntags: [a, b]\ntitle: 'T'\ndate: 2026-06-16\n---\n\nBody.\n",
	"line breaks, unused definitions and fence metadata":
		'one<br>two\n\n[unused]: https://example.com "Kept"\n\n```ts title="a.ts" {1,3}\nlet a = 1;\n```\n',
	"lists saved by an earlier version": LEGACY,
};

describe("Rich mode keeps the document", () => {
	it("reads back every corpus document as it was seeded", async () => {
		const { handle, onChange } = await mount("");
		for (const { name, input } of CORPUS_CASES) {
			const saved = normalizeMarkdown(input);
			handle.seed(saved, { programmatic: true });
			expect(handle.getCanonicalMarkdown(), name).toBe(saved);
		}
		await wait(LISTENER_WAIT);
		expect(onChange).not.toHaveBeenCalled();
	});

	it("changes only the edited paragraph of every corpus document", async () => {
		const { handle } = await mount("");
		for (const { name, input } of CORPUS_CASES) {
			const saved = `Edit here.\n\n${normalizeMarkdown(normalizeMarkdown(input).replace(/^---\n[\s\S]*?\n---\n+/, ""))}`;
			if (normalizeMarkdown(saved) !== saved) continue;
			handle.seed(saved, { programmatic: true });
			typeAfter(handle, "Edit here", " now");
			expect(handle.getCanonicalMarkdown(), name).toBe(
				saved.replace("Edit here", "Edit here now"),
			);
		}
	});

	it.each(
		Object.entries(KEPT),
	)("opens and edits around %s", async (_, kept) => {
		const saved = `${kept}\nEdit here.\n`;
		const { handle, onChange, beforeCreation } = await mount(saved);
		expect(beforeCreation).toBe(saved);
		await wait(LISTENER_WAIT);
		expect(handle.getCanonicalMarkdown()).toBe(saved);
		expect(onChange).not.toHaveBeenCalled();

		typeAfter(handle, "Edit here", " now");
		expect(handle.getCanonicalMarkdown()).toBe(`${kept}\nEdit here now.\n`);
		await wait(LISTENER_WAIT);
		expect(onChange).toHaveBeenCalledTimes(1);
	});

	it("writes an edited block in the canonical form", async () => {
		const { handle } = await mount(LEGACY);
		typeAfter(handle, "two", "!");
		expect(handle.getCanonicalMarkdown()).toBe(
			"- one\n\n- two!\n\nPlain *old* words.\n\nLast words.\n",
		);
		handle.seed('```ts title="a.ts"\nlet a = 1;\n```\n', {
			programmatic: true,
		});
		typeAfter(handle, "let a", "b");
		expect(handle.getCanonicalMarkdown()).toBe(
			'```ts title="a.ts"\nlet ab = 1;\n```\n',
		);
	});

	it("keeps a ghosted line out of what a reader gets", async () => {
		const saved =
			"- first\n- second\n\nKeep this. CUT LINE. Keep that.\n\n- last\n";
		const from = saved.indexOf("CUT LINE.");
		const state = ghosting(emptyWritingState(), from, from + 9, () => "g");
		if (!state) throw new Error("no ghost");
		const history = {
			nodes: [
				{
					nodeId: "n",
					parentNodeId: null,
					patch: encodePatch(computePatch("", saved)),
					snapshot: saved,
					writing: JSON.stringify(state),
				},
			],
			getHeadNodeId: () => "n",
			materializeAt: () => saved,
		};
		const { handle } = await mount(saved);
		typeAfter(handle, "last", " words");
		const live = handle.getCanonicalMarkdown();
		expect(readerMarkdown(live, ghostRangesFor(live, history))).not.toContain(
			"CUT LINE",
		);
	});
});

function paste(handle: MilkdownEditorHandle, html: string) {
	const event = new Event("paste", { bubbles: true, cancelable: true });
	Object.assign(event, {
		clipboardData: {
			items: [],
			getData: (type: string) => (type === "text/html" ? html : ""),
		},
	});
	view(handle).dom.dispatchEvent(event);
}

describe("smart paste in Rich mode", () => {
	it("keeps the formatting of pasted HTML and none of its code", async () => {
		const { handle } = await mount("Edit here.\n");
		paste(
			handle,
			'<h2>Head</h2><p>Some <b>bold</b> <a href="javascript:alert(1)">words</a><img src="x" onerror="alert(1)"></p><ul><li>a</li><li>b</li></ul><script>alert(1)</script>',
		);
		const markdown = handle.getCanonicalMarkdown();
		expect(markdown).toContain("## Head");
		expect(markdown).toContain("**bold**");
		expect(markdown).toContain("- a\n- b\n");
		expect(markdown).not.toMatch(/javascript:|onerror|alert/);
		const { dom } = view(handle);
		expect(dom.querySelector("script, [onerror]")).toBeNull();
		expect(dom.innerHTML).not.toContain("javascript:");
	});
});
