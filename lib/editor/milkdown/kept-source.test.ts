import {
	documentSerializerCtx,
	Editor,
	editorViewCtx,
	markdownSourceKey,
	parserCtx,
	preserveSourceCtx,
	remarkCtx,
	remarkStringifyOptionsCtx,
	rootCtx,
	schemaCtx,
} from "@milkdown/core";
import type { Node } from "@milkdown/prose/model";
import { Selection } from "@milkdown/prose/state";
import { SerializerState } from "@milkdown/transformer";
import { setMarkdown } from "@milkdown/utils";
import { afterEach, describe, expect, it } from "vitest";

import { CANONICAL_STRINGIFY, normalizeMarkdown } from "@/lib/markdown";
import { CORPUS_CASES } from "@/lib/markdown/corpus/cases";
import { parseMarkdown, readTree } from "@/lib/markdown/parse";
import { stringifyMdast } from "@/lib/markdown/serialize";
import { canonicalCommonmark } from "./commonmark";
import { canonicalGfm } from "./gfm";
import { keepSourceOfEditedDocuments, withHiddenText } from "./kept-source";

const SEEDS = 60;

const BLOCKS = [
	"Words, **bold** and [a link](https://a.example).",
	"“Quoted,” she said.",
	"Two\nlines of *words*.",
	"## Title",
	"| A | B |\n| - | - |\n| 1 | 2 |",
	"- a\n- b",
	"* a\n\n* b\n\n  c",
	"3. a\n4. b",
	"- [ ] task\n- [x] done",
	"> a\n> - b",
	"```js\nconst a = 1;\n\nlet b = 2;\n```",
	"<!--flag: a-->",
	"---",
	"See [ref] and [^1].",
	"[ref]: https://r.example",
	"[unused]: https://u.example 'Kept'",
	"[^1]: A note",
	"<br />",
	"Émile écrit. 日本語も。",
	"Words, **bold** and [a link](https://a.example).",
];

const ENDINGS = [
	"Last words.",
	"```\nopen\n\nstill open",
	"~~~",
	"<!-- open",
	"- ```\n  open",
];

const PIECES = [
	"Pasted.\n",
	"- x\n- y\n",
	"1. x\n",
	"# Head\n\nText.\n",
	"> q\n",
	"```\ncode\n```\n",
];

let editors: Editor[] = [];

afterEach(async () => {
	await Promise.all(editors.map((editor) => editor.destroy()));
	editors = [];
	document.body.replaceChildren();
});

async function open() {
	const editor = await Editor.make()
		.config((ctx) => {
			ctx.set(rootCtx, document.body);
			ctx.set(preserveSourceCtx, true);
			ctx.update(remarkStringifyOptionsCtx, (options) => ({
				...options,
				...CANONICAL_STRINGIFY,
			}));
		})
		.use(canonicalCommonmark)
		.use(canonicalGfm)
		.create();
	editors.push(editor);
	const { ctx } = editor;
	const milkdown = ctx.get(documentSerializerCtx);
	const split = SerializerState.createSegmenter(
		ctx.get(schemaCtx),
		ctx.get(remarkCtx),
	);
	keepSourceOfEditedDocuments(ctx);
	const changed = ctx.get(documentSerializerCtx);
	const view = ctx.get(editorViewCtx);
	const sources = () => markdownSourceKey.getState(view.state);
	const whole = (doc: Node) => {
		const markdown = milkdown(doc, sources());
		const kept = sources()?.current;
		return !kept || markdown === kept.source || !markdown.trim()
			? markdown
			: withHiddenText(markdown, kept, () => split(doc));
	};
	return {
		view,
		whole,
		parse: ctx.get(parserCtx),
		seed: (markdown: string) =>
			editor.action(setMarkdown(markdown, { addToHistory: false })),
		changed: (doc: Node) => changed(doc, sources()),
	};
}

function seeded(seed: number) {
	let state = seed;
	const next = () => {
		state = (state * 1664525 + 1013904223) % 4294967296;
		return state / 4294967296;
	};
	const below = (end: number) => Math.floor(next() * end);
	const pick = <T>(from: readonly T[]): T => from[below(from.length)] as T;
	return { below, pick };
}

type Page = Awaited<ReturnType<typeof open>>;

function edit(
	{ view, parse }: Page,
	{ below, pick }: ReturnType<typeof seeded>,
) {
	const { doc, tr, schema } = view.state;
	const index = below(doc.childCount);
	const starts: number[] = [];
	doc.forEach((_, offset) => void starts.push(offset));
	const at = starts[index] ?? 0;
	const block = doc.child(index);
	const inside = below(doc.content.size + 1);
	switch (below(8)) {
		case 0:
			return tr.delete(at, at + block.nodeSize);
		case 1:
			return tr.insert(at, parse(pick(PIECES)).content);
		case 2:
			return tr.insert(at, block);
		case 3:
			return tr.insert(at, schema.nodes.paragraph?.create() ?? block);
		case 4:
			return tr.delete(inside, Math.min(doc.content.size, inside + below(12)));
		case 5:
			return tr.doc.resolve(inside).parent.isTextblock &&
				tr.doc.resolve(inside).depth === 1
				? tr.split(inside)
				: tr;
		default:
			return tr.doc.resolve(inside).parent.isTextblock
				? tr.insertText(pick(["a", " ", "*", "- ", "#", "[ref]"]), inside)
				: tr;
	}
}

describe("a document written after an edit is the document written whole", () => {
	it.each([
		"\n",
		"\r\n",
	])("through random edits, with %j line ends", async (eol) => {
		const page = await open();
		for (let seed = 1; seed <= SEEDS; seed += 1) {
			const random = seeded(seed);
			const blocks = Array.from({ length: 1 + random.below(12) }, () =>
				random.pick(BLOCKS),
			);
			blocks.push(random.pick(ENDINGS));
			page.seed(
				`${blocks.join(random.pick(["\n\n", "\n\n\n"]))}\n`.replaceAll(
					"\n",
					eol,
				),
			);
			for (let step = 0; step < 12; step += 1) {
				const { doc } = page.view.state;
				expect(page.changed(doc), `${seed}:${step}`).toBe(page.whole(doc));
				try {
					page.view.dispatch(edit(page, random));
				} catch (error) {
					if (
						!(error instanceof RangeError) &&
						!(error instanceof Error && error.name === "ReplaceError")
					)
						throw error;
				}
			}
		}
	});

	it("in every corpus document", async () => {
		const page = await open();
		for (const { input } of CORPUS_CASES) {
			page.seed(`Edit here.\n\n${input}\n\nLast words.\n`);
			page.view.dispatch(page.view.state.tr.insertText("now ", 1));
			const { doc } = page.view.state;
			expect(page.changed(doc)).toBe(page.whole(doc));
		}
	});
});

const SENTENCES = [
	"The quiet river carried small boats past the old stone mill.",
	"A **steady** pace matters more than a sudden burst of *inspiration*.",
	"See [the notes](https://example.com/notes) for the longer argument.",
	"Readers notice rhythm long before they notice vocabulary.",
];

function essay(size: number): string {
	let text = "";
	for (let at = 0; text.length < size; at += 1) {
		if (at % 12 === 0) text += `## Section ${at / 12 + 1}\n\n`;
		if (at % 12 === 5) text += "- first point with `code`\n- second point\n\n";
		if (at % 12 === 9)
			text += "> A quoted line.\n\n```ts\nconst n = 1;\n```\n\n";
		text += `${SENTENCES.map((_, next) => SENTENCES[(at + next) % 4]).join(" ")}\n\n`;
	}
	return text.slice(0, -1);
}

function timed<T>(run: () => T): { ms: number; value: T } {
	const start = performance.now();
	const value = run();
	return { ms: performance.now() - start, value };
}

const middle = (times: number[]) =>
	times.toSorted((a, b) => a - b)[times.length >> 1] ?? 0;

it.each([
	100_000, 500_000,
])("writes and reads an edit of %d characters in a part of the time", async (size) => {
	const page = await open();
	page.seed(essay(size));
	const read = (markdown: string) => {
		readTree(markdown);
		return normalizeMarkdown(markdown);
	};
	read(page.changed(page.view.state.doc));
	const whole: number[] = [];
	const changed: number[] = [];
	for (let step = 0; step < 6; step += 1) {
		const { doc, tr } = page.view.state;
		const { from } = Selection.near(doc.resolve(doc.content.size >> 1));
		page.view.dispatch(tr.insertText("a", from));
		const { doc: next } = page.view.state;
		const after = timed(() => read(page.changed(next)));
		const before = timed(() => {
			const markdown = page.whole(next);
			return stringifyMdast(parseMarkdown(markdown));
		});
		expect(after.value).toBe(before.value);
		whole.push(before.ms);
		changed.push(after.ms);
	}
	console.info(
		`${size} characters: ${Math.round(middle(whole))} ms whole, ${Math.round(middle(changed))} ms changed`,
	);
	expect(middle(changed)).toBeLessThan(middle(whole) / 3);
}, 60_000);
