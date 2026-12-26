import { describe, expect, it } from "vitest";

import { ACTIONS, type ActionId } from "./actions";
import { rankMatches, type Searchable } from "./palette-search";

type Entry = Searchable & { id: string };

const commands: Entry[] = ACTIONS.filter((a) => a.inPalette !== false).map(
	(a) => ({
		id: a.id,
		label: a.toggle?.whenOff ?? a.label,
		aliases: a.aliases,
		section: a.section,
		kind: "command",
	}),
);
const doc = (label: string): Entry => ({ id: label, label, kind: "document" });
const all = [
	...commands,
	doc("Talk outline"),
	doc("Interview with a baker"),
	doc("Lighthouse trip"),
];
const top = (query: string) => rankMatches(query, all).map((e) => e.id);

describe("palette search", () => {
	const PLAIN: [string, ActionId][] = [
		["dark mode", "appearance-dark"],
		["save version", "checkpoint"],
		["share", "manage-sharing"],
		["font", "toggle-font"],
		["spelling", "toggle-spellcheck"],
		["bigger text", "zoom-in"],
		["table of contents", "toggle-outline"],
		["rename", "rename-document"],
		["delete document", "delete-document"],
		["split", "split-v"],
		["word goal", "set-goal"],
		["keyboard shortcuts", "show-shortcuts"],
		["passive voice", "toggle-lint"],
		["export word", "export-docx"],
		["zen", "toggle-focus"],
		["lint", "toggle-lint"],
		["outline", "toggle-outline"],
	];
	it.each(PLAIN)("finds %s in the first three", (query, id) => {
		expect(top(query).slice(0, 3)).toContain(id);
	});

	it("finds a document by any word in its title", () => {
		expect(top("baker")[0]).toBe("Interview with a baker");
		expect(top("interv")[0]).toBe("Interview with a baker");
	});

	it("puts a name that says the phrase above one that only answers to it", () => {
		const named = { kind: "command" as const, label: "Write in rich text" };
		const aliased = {
			kind: "command" as const,
			label: "Export web page (.html)",
			aliases: ["rich text"],
		};
		expect(rankMatches("rich text", [aliased, named])[0]).toBe(named);
	});

	it("returns nothing for text that is in no name", () => {
		expect(top("zzzz")).toEqual([]);
	});

	it("needs every word to match", () => {
		expect(top("outline zebra")).toEqual([]);
	});

	it("ignores accents and case", () => {
		expect(rankMatches("RESUME", [doc("Résumé")])).toHaveLength(1);
	});
});
