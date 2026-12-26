import { beforeEach, expect, it, vi } from "vitest";

import { caretInCanonical } from "@/lib/editor/markdown-caret";
import { normalizeMarkdown } from "./normalize";
import { readTree } from "./parse";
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
