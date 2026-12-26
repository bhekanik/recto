import { describe, expect, it } from "vitest";
import {
	adding,
	addingAll,
	choosing,
	ghostContaining,
	ghosting,
	groupContaining,
	removing,
	removingRanges,
	reviving,
} from "./edits";
import {
	emptyWritingState,
	validateWritingState,
	type WritingState,
} from "./state";

describe("ghost edits on the web", () => {
	it("ghosts a range, joins touching ghosts, finds and revives them", () => {
		let id = 0;
		const next = () => `g${++id}`;
		let state = ghosting(emptyWritingState(), 5, 10, next);
		expect(state?.ghosts).toEqual([{ id: "g1", location: 5, length: 5 }]);
		state = ghosting(state ?? emptyWritingState(), 10, 14, next);
		expect(state?.ghosts).toEqual([{ id: "g2", location: 5, length: 9 }]);
		const ghost = ghostContaining(state ?? emptyWritingState(), 7);
		expect(ghost?.id).toBe("g2");
		expect(reviving(state ?? emptyWritingState(), "g2").ghosts).toEqual([]);
		expect(ghosting(emptyWritingState(), 4, 4, next)).toBeNull();
	});
});

describe("alternative edits on the web, as on the Mac", () => {
	const text = "Like a thumbtack, for example, and the tension.";
	const at = (word: string) => text.indexOf(word);

	it("adds, chooses with an article, and removes", () => {
		let id = 0;
		const next = () => `id${++id}`;
		let state = adding(
			emptyWritingState(),
			"eraser",
			"human",
			"word",
			at("thumbtack"),
			at("thumbtack") + 9,
			text,
			next,
		);
		state =
			state &&
			adding(
				state,
				"pressure",
				"ai",
				"word",
				at("tension"),
				at("tension") + 7,
				text,
				next,
			);
		if (!state) throw new Error("adding failed");
		expect(
			state.alternatives.map((g) => g.candidates.map((c) => c.text)),
		).toEqual([
			["thumbtack", "eraser"],
			["tension", "pressure"],
		]);
		expect(
			adding(
				state,
				"x",
				"human",
				"word",
				at("thumbtack") + 2,
				at("thumbtack") + 5,
				text,
				next,
			),
		).toBeNull();
		const group = state.alternatives[0];
		const eraser = group?.candidates[1];
		if (!group || !eraser) throw new Error("missing group");
		const choice = choosing(state, eraser.id, group.id, text, {
			from: 5,
			to: 6,
			text: "an",
		});
		if (!choice) throw new Error("choosing failed");
		const result = choice.markdown;
		expect(result).toBe("Like an eraser, for example, and the tension.");
		const [eraserGroup, tensionGroup] = choice.state.alternatives;
		expect(
			eraserGroup &&
				result.slice(
					eraserGroup.location,
					eraserGroup.location + eraserGroup.length,
				),
		).toBe("eraser");
		expect(
			tensionGroup &&
				result.slice(
					tensionGroup.location,
					tensionGroup.location + tensionGroup.length,
				),
		).toBe("tension");
		expect(removing(state, group.activeId, group.id)).toBeNull();
		expect(removing(state, eraser.id, group.id)?.alternatives).toHaveLength(1);
		expect(groupContaining(state, at("tension") + 7)?.id).toBe(
			state.alternatives[1]?.id,
		);
	});

	it("keeps the marks around a passage that cuts them, there and back", () => {
		const cut = "One two **three four** five. A ghost.";
		const from = cut.indexOf("two");
		const ghost = cut.indexOf("A ghost");
		let id = 0;
		const state = adding(
			{
				...emptyWritingState(),
				ghosts: [{ id: "ghost", location: ghost, length: 7 }],
			},
			"new text",
			"human",
			"sentence",
			from,
			cut.indexOf(" four"),
			cut,
			() => `id${++id}`,
		);
		const group = state?.alternatives[0];
		const [original, wording] = group?.candidates ?? [];
		if (!state || !group || !original || !wording) throw new Error("no group");
		const there = choosing(state, wording.id, group.id, cut);
		if (!there) throw new Error("refused");
		const back = choosing(there.state, original.id, group.id, there.markdown);
		expect([there.markdown, back?.markdown]).toEqual([
			"One new text **four** five. A ghost.",
			cut,
		]);
		for (const { state, markdown } of [there, back ?? there]) {
			expect(validateWritingState(state, markdown)).toEqual(state);
			const [{ location, length } = { location: 0, length: 0 }] = state.ghosts;
			expect(markdown.slice(location, location + length)).toBe("A ghost");
		}
	});

	it.each([
		["One **foobar** four.\n", "One **foo"],
		["One **foobar** four.\n", "bar** four"],
		["One _foobar_ four.\n", "One _foo"],
		["One ~~foobar~~ four.\n", "bar~~ four"],
		["One `foobar` four.\n", "One `foo"],
		["One ``foo` bar`` four.\n", "bar`` four"],
		["One **two three** four.\n", "**two"],
		["One **two three** four.\n", " three** four"],
		["One **two _three four_ five** six.\n", "**two _three"],
		["One **two three** and **four five** six.\n", "three** and **four"],
		["One **two three four** five.\n", "three"],
		["> One **two\n> three** four.\n", "**two"],
		["Go [home page](https://x.example) now.\n", "Go [home"],
		[
			"Go [home page](https://x.example) now.\n",
			"page](https://x.example) now",
		],
		["See [home page] now.\n\n[home page]: https://x.example\n", "See [home"],
		["See [home page][id] now.\n\n[id]: https://x.example\n", "page][id] now"],
		["Press `a` `b` or **c** **d**.\n", "`a`"],
		["Press `a` `b` or **c** **d**.\n", "**d**"],
	])("goes from %j to a wording for %j and back to the same text", (markdown, passage) => {
		const from = markdown.indexOf(passage);
		for (const wording of ["Hi", "**Hey** you"]) {
			let id = 0;
			const state = adding(
				emptyWritingState(),
				wording,
				"human",
				"sentence",
				from,
				from + passage.length,
				markdown,
				() => `id${++id}`,
			);
			const group = state?.alternatives[0];
			const [original, other] = group?.candidates ?? [];
			if (!state || !group || !original || !other) throw new Error("no group");
			const there = choosing(state, other.id, group.id, markdown);
			if (!there) throw new Error("refused");
			const back = choosing(there.state, original.id, group.id, there.markdown);
			expect(back?.markdown).toBe(markdown);
		}
	});

	it.each([
		[
			"a joined mark",
			"One **two** **three** **four** five.",
			" **three** ",
			["**two**", "two"],
			["**four**", null],
		],
		[
			"a mark closed before a space",
			"One **two three** four.",
			"three",
			["two ", "two"],
			["two ", "One **new**  four."],
		],
		[
			"a joined mark beside other words",
			"One **two** **three** **four** five.",
			" **three** ",
			["One **two**", "One "],
			["**four** five.", null],
		],
		[
			"the words after a footnote",
			"Keep big[^1] now.\n\n[^1]: Note.\n",
			" now.",
			["Keep big[^1] now.", "Keep big[^1]"],
			["Keep big[^1] now.", "new \n\n[^1]: Note.\n"],
		],
		[
			"the words after an image",
			"See ![cat](https://x.y/a.png) now.",
			" now.",
			["See ![cat](https://x.y/a.png) now.", "See ![cat](https://x.y/a.png)"],
			["See ![cat](https://x.y/a.png) now.", "new "],
		],
		[
			"the words after a flag",
			"A wave<!--flag: rework--> now.",
			" now.",
			["A wave<!--flag: rework--> now.", "A wave<!--flag: rework-->"],
			["A wave<!--flag: rework--> now.", "new "],
		],
	] as const)("leaves no half mark in a ghost or a passage after %s", (_, base, cut, [
		ghost,
		ghostLeft,
	], [passage, chosen]) => {
		const at = (words: string) => ({
			location: base.indexOf(words),
			length: words.length,
		});
		const state: WritingState = {
			version: 1,
			ghosts: [{ id: "ghost", ...at(ghost) }],
			alternatives: [
				{
					id: "group",
					scope: "word",
					...at(passage),
					candidates: [
						{ id: "old", text: passage, author: "human" },
						{ id: "new", text: "new ", author: "human" },
					],
					activeId: "old",
					detached: false,
				},
			],
		};
		const from = base.indexOf(cut);
		const range = { from, to: from + cut.length };
		const left = removingRanges(state, base, [range]);
		if (!left) throw new Error("refused");
		const [{ location, length } = { location: 0, length: 0 }] =
			left.state.ghosts;
		expect(left.markdown.slice(location, location + length)).toBe(ghostLeft);
		expect(left.state.alternatives[0]?.detached).toBe(chosen === null);
		const next = choosing(left.state, "new", "group", left.markdown);
		expect(next?.markdown ?? null).toBe(chosen);
	});

	it("makes one mark again when the words around the passage changed", () => {
		const markdown = "One **two three** four.\n";
		let id = 0;
		const state = adding(
			emptyWritingState(),
			"Hi",
			"human",
			"word",
			4,
			9,
			markdown,
			() => `id${++id}`,
		);
		const group = state?.alternatives[0];
		const [original, other] = group?.candidates ?? [];
		if (!state || !group || !original || !other) throw new Error("no group");
		const there = choosing(state, other.id, group.id, markdown);
		if (!there) throw new Error("refused");
		const bold = there.markdown.replace("three", "3 or 4");
		const plain = there.markdown.replace("**three**", "three");
		expect(
			[bold, plain].map(
				(draft) =>
					choosing(there.state, original.id, group.id, draft)?.markdown,
			),
		).toEqual(["One **two 3 or 4** four.\n", "One **two** three four.\n"]);
	});
});

describe("AI wordings added together", () => {
	const text = "The tension held.";
	const from = text.indexOf("tension");
	const to = from + "tension".length;

	it("starts one passage for all of them, marked as the AI's, skipping repeats", () => {
		let id = 0;
		const next = () => `id${++id}`;
		const state = addingAll(
			emptyWritingState(),
			["strain", "pressure", "strain"],
			"ai",
			"word",
			from,
			to,
			text,
			next,
		);
		expect(state?.alternatives).toHaveLength(1);
		expect(
			state?.alternatives[0]?.candidates.map((c) => [c.text, c.author]),
		).toEqual([
			["tension", "human"],
			["strain", "ai"],
			["pressure", "ai"],
		]);
	});

	it("refuses a passage overlapping another, and leaves a known wording alone", () => {
		const newId = () => crypto.randomUUID();
		const state = adding(
			emptyWritingState(),
			"tension held",
			"human",
			"sentence",
			from,
			text.length - 1,
			text,
			newId,
		);
		if (!state) throw new Error("no state");
		expect(
			addingAll(state, ["strain"], "ai", "word", from, to, text, newId),
		).toBeNull();
		expect(
			addingAll(
				state,
				["tension held"],
				"ai",
				"sentence",
				from,
				text.length - 1,
				text,
				newId,
			),
		).toBe(state);
	});
});
