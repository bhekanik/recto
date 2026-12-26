import { beforeEach, expect, it, vi } from "vitest";

import { caretInCanonical } from "@/lib/editor/markdown-caret";
import { addingAll, choosing } from "@/lib/writing/edits";
import { emptyWritingState } from "@/lib/writing/state";
import { normalizeMarkdown } from "./normalize";
import { knownTree, readTree } from "./parse";
import { spliceMarkdown, spliceOut } from "./splice";

const read = vi.hoisted(() => ({ characters: 0 }));

vi.mock("./parse", async (importOriginal) => {
	const original = await importOriginal<typeof import("./parse")>();
	return {
		...original,
		parseMarkdown(markdown: string) {
			read.characters += markdown.length;
			return original.parseMarkdown(markdown);
		},
	};
});

const LISTS = [
	["with no blank lines", "\n"],
	["with a blank line between the items", "\n\n"],
] as const;

const listWith = (gap: string, bullet = "-") =>
	`${Array.from({ length: 400 }, (_, item) => `${bullet} The old river has **item** ${item}.`).join(gap)}\n`;

beforeEach(() => {
	read.characters = 0;
});

it.each(
	LISTS,
)("changes a word in a long list %s without a read of the whole list", (_, gap) => {
	const list = listWith(gap);
	const from = list.indexOf("river", list.length / 2);
	const range = { from, to: from + "river".length };
	readTree(list);

	const changed = spliceMarkdown(list, range, "stream");
	const cut = spliceOut(list, [range]);

	expect(changed?.markdown).toBe(
		`${list.slice(0, from)}stream${list.slice(range.to)}`,
	);
	expect(cut?.markdown).toBe(list.slice(0, from) + list.slice(range.to));
	expect(read.characters).toBeLessThan(list.length / 4);
});

it.each(
	LISTS,
)("finds the caret in a long list %s without a read of the whole list", (_, gap) => {
	const typed = listWith(gap, "*");
	const canonical = normalizeMarkdown(typed);
	const caret = typed.indexOf("river", typed.length / 2);
	read.characters = 0;

	expect(caretInCanonical(typed, caret, canonical)).toBe(caret);
	expect(caretInCanonical(canonical, caret, canonical)).toBe(caret);
	expect(read.characters).toBeLessThan(typed.length / 4);
});

it.each([
	["paragraphs", ""],
	["list items", "- "],
	["paragraphs in a quote", "> "],
	["list items in a quote", "> - "],
])("chooses a wording in many %s without a read of the whole draft", (_, mark) => {
	const gap = mark.startsWith(">") ? "\n>\n" : "\n\n";
	const lines = Array.from(
		{ length: 400 },
		(_, line) => `${mark}The old river has **word${line}** and a turn.`,
	);
	const markdown = `${lines.join(gap)}\n`;
	const from = markdown.indexOf("word200");
	let id = 0;
	const state = addingAll(
		emptyWritingState(),
		["vivid", "bright"],
		"human",
		"word",
		from,
		from + "word200".length,
		markdown,
		() => `id${++id}`,
	);
	const [group] = state?.alternatives ?? [];
	const [, vivid, bright] = group?.candidates ?? [];
	if (!state || !group || !vivid || !bright) throw new Error("No wordings");
	readTree(markdown);
	read.characters = 0;

	const first = choosing(state, vivid.id, group.id, markdown);
	if (!first) throw new Error("refused");
	readTree(first.markdown);
	const second = choosing(first.state, bright.id, group.id, first.markdown);

	expect(second?.markdown).toBe(markdown.replace("word200", "bright"));
	expect(knownTree(first.markdown)).toBeDefined();
	expect(read.characters).toBeLessThan(markdown.length / 2);
});

it.each([
	["spaces in the label", "r", "[ r ]"],
	["another case", "Straße", "[STRASSE]"],
	["an escape in the label", "a\\[b", "[a\\[b]"],
	["a line break in the label", "two words", "[two\n  words]"],
])("keeps a link to a definition elsewhere with %s", (_, label, reference) => {
	const definition = `[${label}]: https://a.example`;
	const link = `[x]${reference}`;
	for (const draft of [
		`- one\n\n  ${definition}\n\n- two\n\n- three\n\n- see ${link}\n`,
		`${definition}\n\none\n\ntwo\n\nsee ${link.replace("\n  ", "\n")}\n`,
	]) {
		const at = draft.indexOf("see ") + 4;
		const spliced = spliceMarkdown(draft, { from: at, to: at + 1 }, "y");
		expect(spliced?.markdown).toBe(`${draft.slice(0, at)}y${draft.slice(at)}`);
	}
});
