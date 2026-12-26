import type { Node } from "@milkdown/prose/model";
import { TextSelection } from "@milkdown/prose/state";
import { SerializerState } from "@milkdown/transformer";
import type { EditorView } from "prosemirror-view";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { computePatch, encodePatch } from "@/lib/history/patch";
import {
	countWords,
	normalizeMarkdown,
	splitFrontmatter,
} from "@/lib/markdown";
import { CORPUS_CASES } from "@/lib/markdown/corpus/cases";
import { ghosting } from "@/lib/writing/edits";
import { readerMarkdown } from "@/lib/writing/reader";
import { emptyWritingState, ghostRangesFor } from "@/lib/writing/state";
import header from "@/packages/editor-fixtures/header.json";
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

async function mount(saved?: string, smartPaste = true) {
	const onChange = vi.fn();
	const host = document.body.appendChild(document.createElement("div"));
	const ref = createRef<MilkdownEditorHandle>();
	root = createRoot(host);
	act(() => {
		root?.render(createElement(MilkdownEditor, { ref, onChange, smartPaste }));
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
	"a table with only a header": "| A | B |\n| - | - |\n",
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
		header.cases.filter(({ isHeader }) => !isHeader),
	)("shows $name, and keeps it through typing and a change of view", async ({
		markdown,
	}) => {
		const passage = normalizeMarkdown(markdown);
		const saved = `${passage}\nEdit here.\n`;
		const { handle } = await mount(saved);
		const words = /[A-Z][^\r\n]*/.exec(passage)?.[0] ?? "";
		expect(view(handle).state.doc.textContent).toContain(words);

		typeAfter(handle, "Edit here", " now");
		const typed = `${passage}\nEdit here now.\n`;
		expect(handle.getCanonicalMarkdown()).toBe(typed);

		const raw = normalizeMarkdown(typed);
		expect(raw).toBe(typed);
		handle.seed(raw, { programmatic: true });
		expect(view(handle).state.doc.textContent).toContain(words);
		typeAfter(handle, words, "!");
		const edited = handle.getCanonicalMarkdown();
		expect(edited).toContain(`${words}!`);
		expect(splitFrontmatter(edited).body).toBe(edited);
		expect(countWords(edited)).toBe(countWords(typed));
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

	it.each([
		[
			"one block",
			"Para one.\n\n[unused]: https://example.com\n",
			"Para one!.\n\n[unused]: https://example.com\n",
		],
		[
			"a definition between blocks",
			"Para one.\n\n[unused]: https://example.com\n\nPara two.\n",
			"Para one!.\n\n[unused]: https://example.com\n\nPara two!.\n",
		],
		[
			"definitions around the blocks",
			"[a]: https://a.example\n\n[b]: https://b.example\n\nPara one.\n\nPara two.\n\n[c]: https://c.example\n",
			"[a]: https://a.example\n\n[b]: https://b.example\n\nPara one!.\n\nPara two!.\n\n[c]: https://c.example\n",
		],
		[
			"Windows line ends",
			"Para one.\r\n\r\nPara two.\r\n",
			"Para one!.\r\n\r\nPara two!.\r\n",
		],
	])("keeps what the page hides when every block was edited: %s", async (_, saved, edited) => {
		const { handle } = await mount(saved);
		for (const words of ["Para one", "Para two"]) {
			if (saved.includes(words)) typeAfter(handle, words, "!");
		}
		expect(handle.getCanonicalMarkdown()).toBe(edited);
	});

	it.each([
		["Windows line ends", "Para one.\r\n\r\nPara two.\r\n"],
		["an unused definition", "Para one.\n\n[a]: https://a.example\n"],
	])("reads a document with %s once for each edit", async (_, saved) => {
		let passes = 0;
		const counted =
			<T>(serialize: (doc: Node) => T) =>
			(doc: Node) => {
				passes += 1;
				return serialize(doc);
			};
		const { create, createSegmenter } = SerializerState;
		vi.spyOn(SerializerState, "create").mockImplementation((...args) =>
			counted(create(...args)),
		);
		vi.spyOn(SerializerState, "createSegmenter").mockImplementation((...args) =>
			counted(createSegmenter(...args)),
		);
		const { handle } = await mount(saved);
		vi.restoreAllMocks();
		const passesOf = (read: () => void) => {
			passes = 0;
			read();
			return passes;
		};
		const read = () => handle.getCanonicalMarkdown();
		read();
		expect(passesOf(read)).toBe(0);
		typeAfter(handle, "Para one", "!");
		read();
		typeAfter(handle, "Para one!", "!");
		expect(passesOf(read)).toBeLessThanOrEqual(2);
		expect(passesOf(read)).toBe(0);
	});

	it.each([
		["    ", "Hello\n"],
		["---\ntitle: T\n---   ", "---\ntitle: T\n---   \n\nHello\n"],
	])("takes words typed into %j as a paragraph", async (saved, typed) => {
		const { handle } = await mount(saved);
		expect(handle.getCanonicalMarkdown()).toBe(saved);
		view(handle).dispatch(view(handle).state.tr.insertText("Hello", 1));
		expect(handle.getCanonicalMarkdown()).toBe(typed);
	});

	it("reports words that are typed again after they were taken back", async () => {
		const { handle, onChange } = await mount("Edit here.\n");
		typeAfter(handle, "Edit here", " now");
		await wait(LISTENER_WAIT);
		handle.seed("Edit here.\n", { programmatic: true });
		typeAfter(handle, "Edit here", " now");
		await wait(LISTENER_WAIT);
		expect(onChange).toHaveBeenCalledTimes(2);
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

function transfer(html: string, text = "") {
	return {
		items: [],
		files: [],
		clearData: () => {},
		setData: () => {},
		getData: (type: string) =>
			({ "text/html": html, "text/plain": text })[type] ?? "",
	};
}

function send(
	handle: MilkdownEditorHandle,
	type: string,
	data: Partial<
		Record<"clipboardData" | "dataTransfer", ReturnType<typeof transfer>>
	>,
) {
	const event = new Event(type, { bubbles: true, cancelable: true });
	view(handle).dom.dispatchEvent(Object.assign(event, data));
}

function paste(handle: MilkdownEditorHandle, html: string, text?: string) {
	send(handle, "paste", { clipboardData: transfer(html, text) });
}

function pointAt(handle: MilkdownEditorHandle, pos: number) {
	view(handle).posAtCoords = () => ({ pos, inside: 0, affinity: 0 });
}

const HOSTILE =
	'<b>new</b> <a href="javascript:alert(1)">words</a><span data-type="html" data-value="&lt;script&gt;alert(1)&lt;/script&gt;"></span>';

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

	it.each([
		[
			"words into a sentence",
			"Start text.\n",
			6,
			"<p>ed</p>",
			"Started text.\n",
		],
		["a heading into an empty document", "", 1, "<h2>Head</h2>", "## Head\n"],
		[
			"a heading before a sentence",
			"Start text.\n",
			1,
			"<h2>Head</h2>",
			"## Head\n\nStart text.\n",
		],
		[
			"a heading into a sentence",
			"Start text.\n",
			6,
			"<h2>Head</h2>",
			"Start\n\n## Head\n\ntext.\n",
		],
		[
			"a heading after a sentence",
			"Start text.\n",
			12,
			"<h2>Head</h2>",
			"Start text.\n\n## Head\n",
		],
		[
			"a heading into an empty list item",
			"- a\n-\n",
			8,
			"<h2>Head</h2>",
			"- a\n- ## Head\n",
		],
		[
			"a list into a sentence, after a space",
			"Start text.\n",
			7,
			"<ul><li>a</li><li>b</li></ul>",
			"Start\n\n- a\n- b\n\ntext.\n",
		],
		[
			"two paragraphs into a sentence",
			"Start text.\n",
			6,
			"<p>ed.</p><p>Two</p>",
			"Started.\n\nTwo text.\n",
		],
		[
			"a heading and a list at the end of a sentence",
			"Start text.\n",
			12,
			"<h2>Head</h2><ul><li>a</li><li>b</li></ul>",
			"Start text.\n\n## Head\n\n- a\n- b\n",
		],
		[
			"words into a code block",
			"```\nab\n```\n",
			2,
			"<p><b>x</b></p>",
			"```\naxb\n```\n",
		],
	])("pastes %s without extra lines", async (_, saved, at, html, result) => {
		const { handle } = await mount(saved);
		const { state } = view(handle);
		view(handle).dispatch(
			state.tr.setSelection(TextSelection.create(state.doc, at)),
		);
		paste(handle, html, html.replace(/<[^>]+>/g, ""));
		expect(handle.getCanonicalMarkdown()).toBe(result);
		expect(view(handle).state.selection.empty).toBe(true);
	});

	it.each([
		["paste", "clipboardData"],
		["drop", "dataTransfer"],
	] as const)("takes HTML without plain text into a code block as text on %s", async (type, data) => {
		const { handle } = await mount("```\nab\n```\n");
		const { state } = view(handle);
		view(handle).dispatch(
			state.tr.setSelection(TextSelection.create(state.doc, 2)),
		);
		pointAt(handle, 2);
		send(handle, type, {
			[data]: transfer(
				'<h2>Head</h2><p><b>bold</b><img src="javascript:alert(1)"></p>',
			),
		});
		expect(handle.getCanonicalMarkdown()).toBe("```\naHead\nboldb\n```\n");
	});

	it("keeps the indentation of code at the end of the replaced text", async () => {
		const { handle } = await mount("Start word.\n\n```\n    indented()\n```\n");
		const { state } = view(handle);
		view(handle).dispatch(
			state.tr.setSelection(TextSelection.create(state.doc, 7, 14)),
		);
		paste(handle, "<h2>Head</h2>");
		expect(handle.getCanonicalMarkdown()).toBe(
			"Start\n\n## Head\n\n```\n    indented()\n```\n",
		);
	});

	it("drops a heading into a sentence as a block of its own", async () => {
		const { handle } = await mount("Start text.\n");
		pointAt(handle, 12);
		send(handle, "drop", { dataTransfer: transfer("<h2>Head</h2>") });
		expect(handle.getCanonicalMarkdown()).toBe("Start text.\n\n## Head\n");
	});

	it("reports a paste at once, as a step apart from the typing before it", async () => {
		const { handle, onChange } = await mount("Edit here.\n");
		const reported: [string, boolean][] = [];
		onChange.mockImplementation(({ structural }) =>
			reported.push([handle.getCanonicalMarkdown(), Boolean(structural)]),
		);
		typeAfter(handle, "Edit here", " One");
		paste(handle, "<p>Two</p>", "Two");
		expect(reported).toEqual([
			["Edit here One.\n", false],
			[handle.getCanonicalMarkdown(), true],
		]);
		await wait(LISTENER_WAIT);
		expect(onChange).toHaveBeenCalledTimes(2);
	});

	it("drops outside HTML where it lands, without its code", async () => {
		const { handle } = await mount("Edit here.\n");
		pointAt(handle, 6);
		send(handle, "drop", { dataTransfer: transfer(HOSTILE) });
		expect(handle.getCanonicalMarkdown()).toBe("Edit **new** [words]()here.\n");
	});

	it("moves its own text unchanged on a drag", async () => {
		const { handle } = await mount(
			"One <!--flag: note--> [two](javascript:x)\n\nLast.\n",
		);
		const { state } = view(handle);
		const first = state.doc.firstChild;
		if (!first) throw new Error("no paragraph");
		view(handle).dispatch(
			state.tr.setSelection(
				TextSelection.create(state.doc, 1, first.nodeSize - 1),
			),
		);
		pointAt(handle, 2);
		send(handle, "dragstart", { dataTransfer: transfer("") });
		pointAt(handle, state.doc.content.size - 1);
		send(handle, "drop", { dataTransfer: transfer("<p>One two</p>") });
		expect(handle.getCanonicalMarkdown()).toMatch(
			/Last\.One <!--flag: note--> \[two\]\(javascript:x\)\n$/,
		);
		expect(handle.getCanonicalMarkdown().match(/One/g)).toHaveLength(1);
	});

	it("keeps formatting but no code when smart paste is off", async () => {
		const { handle } = await mount("Edit here.\n", false);
		paste(handle, HOSTILE);
		expect(handle.getCanonicalMarkdown()).toBe(
			"Edit here.**new** words\\<script>alert(1)\\</script>\n",
		);
		expect(view(handle).dom.querySelector('[data-type="html"]')).toBeNull();
	});

	it("falls back to plain text when nothing safe is left", async () => {
		const { handle } = await mount("Edit here.\n");
		const empty = HOSTILE.slice(HOSTILE.indexOf("<span"));
		paste(handle, empty);
		expect(handle.getCanonicalMarkdown()).toBe("Edit here.\n");
		paste(handle, empty, " Plain.");
		expect(handle.getCanonicalMarkdown()).toBe("Edit here. Plain.\n");
		pointAt(handle, 5);
		send(handle, "drop", { dataTransfer: transfer(empty, " me") });
		expect(handle.getCanonicalMarkdown()).toBe("Edit me here. Plain.\n");
	});
});

describe("links in Rich mode", () => {
	it("makes only links an export allows live, and keeps the Markdown", async () => {
		const saved =
			"[a](javascript:x) [b](ftp://a.example) [c](irc://a.example) [d](/doc/x)\n";
		const { handle } = await mount(saved);
		const links = [...view(handle).dom.querySelectorAll("a")];
		expect(links.map((link) => link.getAttribute("href"))).toEqual([
			null,
			null,
			"irc://a.example",
			"/doc/x",
		]);
		typeAfter(handle, "d", "!");
		expect(handle.getCanonicalMarkdown()).toBe(saved.replace("x)\n", "x)!\n"));
	});
});

describe("images in Rich mode", () => {
	const PNG = "data:image/png;base64,iVBORw0KGgo=";
	const UNSAFE = [
		"javascript:alert(1)",
		"file:///etc/passwd",
		"data:image/svg+xml;base64,PHN2Zy8+",
		"data:text/html,x",
		"blob:https://other.example/1",
	];

	it("loads only safe addresses, and keeps the Markdown", async () => {
		const safe = ["https://a.example/x.png", "/x.png", PNG];
		const saved = `Edit here.\n\n${[...safe, ...UNSAFE].map((src) => `![x](${src})`).join("\n\n")}\n`;
		const { handle } = await mount(saved);
		const images = [...view(handle).dom.querySelectorAll('img[alt="x"]')];
		expect(images.map((image) => image.getAttribute("src"))).toEqual([
			...safe,
			...UNSAFE.map(() => null),
		]);
		typeAfter(handle, "Edit here", " now");
		expect(handle.getCanonicalMarkdown()).toBe(
			saved.replace("Edit here", "Edit here now"),
		);
	});

	it.each([
		true,
		false,
	])("leaves unsafe ones out of a paste (smart paste %s)", async (smartPaste) => {
		const { handle } = await mount("Edit here.\n", smartPaste);
		const html = UNSAFE.map((src) => `<img src="${src}" alt="bad">`).join("");
		paste(handle, `<p>${html}<img src="https://a.example/x.png" alt="ok"></p>`);
		const markdown = handle.getCanonicalMarkdown();
		expect(markdown).toContain("![ok](https://a.example/x.png");
		expect(markdown).not.toContain("bad");
	});
});
