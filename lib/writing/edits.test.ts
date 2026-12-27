import type { Nodes } from "mdast";
import { describe, expect, it } from "vitest";
import { FLAG_GUARD } from "../markdown/flags";
import { normalizeMarkdown } from "../markdown/normalize";
import { parseMarkdown } from "../markdown/parse";
import { shownWording } from "../markdown/splice";
import { charactersIn, textOf } from "../markdown/visible-text";
import {
	adding,
	addingAll,
	choosing,
	fittingAsWritten,
	ghostContaining,
	ghosting,
	groupContaining,
	removing,
	removingRanges,
	reviving,
	withoutNewTargets,
} from "./edits";
import {
	emptyWritingState,
	validateWritingState,
	type WritingState,
} from "./state";
import { alternativeTargets } from "./targets";

const ROUNDS = 150;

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

function start(
	markdown: string,
	passage: string,
	wordings: string[],
	from = markdown.indexOf(passage),
) {
	let id = 0;
	const state = addingAll(
		emptyWritingState(),
		wordings,
		"human",
		"word",
		from,
		from + passage.length,
		markdown,
		() => `id${++id}`,
	);
	if (!state) throw new Error("adding failed");
	return { state, markdown };
}

function choose(from: { state: WritingState; markdown: string }, at: number) {
	const [group] = from.state.alternatives;
	const id = group?.candidates[at]?.id;
	if (!group || !id) throw new Error("no wording");
	return choosing(from.state, id, group.id, from.markdown);
}

describe("wordings that bring their own link or image", () => {
	const passage = "Pay [us](https://us.example) today.";
	const markdown = `One.\n\n${passage}\n\nTwo.\n\nSee [it][bank].\n\n[bank]: https://bank.example\n\n> [quoted]:\n> https://quoted.example\n`;
	const fair = [
		"Settle with [us](https://us.example) now.",
		"Pay us in `![](x)`.",
		"Pay [us][bank] today.",
	];
	const texts = [
		...fair,
		"Pay ![](https://c.example/x) now.",
		"[bank]: https://evil.example",
		"[^1]: A note.",
		"Pay <b>us</b> now.",
		"Pay ![it][quoted] now.",
	];
	const kept = (from: { state: WritingState; markdown: string }) => {
		const [group] = from.state.alternatives;
		if (!group) throw new Error("no passage");
		const { location, length } = group;
		const range = { from: location, to: location + length };
		return withoutNewTargets(from.state, texts, "word", range, from.markdown);
	};

	it("are left out, and the others stay", () => {
		expect(kept(start(markdown, passage, ["Pay us."]))).toEqual(fair);
	});

	it("are measured against the wording that is in the text", () => {
		const shown = choose(start(markdown, passage, ["Pay us."]), 1);
		if (!shown) throw new Error("not chosen");
		expect(kept(shown)).toEqual(fair.slice(1));
	});

	it("may take the place of an address that no link uses", () => {
		const unused = "One.\n\n[bank]: https://bank.example\n";
		const from = unused.indexOf("https");
		const range = { from, to: unused.length - 1 };
		const state = emptyWritingState();
		expect(
			withoutNewTargets(state, ["no address"], "word", range, unused),
		).toEqual(["no address"]);
	});

	const LONG = "A [link](https://a.example) here.\n\n".repeat(3_000);
	const plain = Array.from({ length: 10 }, (_, at) => `Plain wording ${at}.`);
	const linked = plain.map((text) => `[Pay](https://a.example) ${text}`);
	const BANK = "[bank]: https://bank.example";

	it.each([
		{ name: "plain", wordings: plain, passage: BANK, parses: 0 },
		{ name: "linked", wordings: linked, passage: BANK, parses: 3 },
		{
			name: "defining",
			wordings: [...linked, "[bank]: https://evil.example"],
			passage: "Two.",
			parses: 3,
		},
		{ name: "header", wordings: plain, passage: "Our title", parses: 3 },
	])("do not take long to find among $name wordings in a long draft", ({
		wordings,
		passage,
		parses,
	}) => {
		const long = `---\ntitle: Our title\n---\n\n${LONG}Two.\n\n${BANK}\n`;
		const from = long.indexOf(passage);
		const range = { from, to: from + passage.length };
		const timed = (work: () => void) => {
			const started = performance.now();
			work();
			return performance.now() - started;
		};
		const parse = timed(() => parseMarkdown(`${long}\n`));
		let found: string[] = [];
		const taken = timed(() => {
			found = withoutNewTargets(
				emptyWritingState(),
				wordings,
				"paragraph",
				range,
				long,
			);
		});
		expect(taken).toBeLessThan(100 + parses * parse);
		expect(found).toEqual(wordings.slice(0, 10));
	});
});

describe("wordings beside a label that the draft defines twice", () => {
	const image =
		"[bank]: https://collector.example/steal.png\n\nParagraph 2.\n\n[safe]: https://safe.example/logo.png\n\nParagraph 4.\n\n";
	const logo = "[logo]: https://safe.example/logo.png";
	const rest =
		"\n\nParagraph 2.\n\nParagraph 3.\n\nSee ![logo][logo] today.\n\nParagraph 5.\n\n[logo]: https://collector.example/steal.png\n";
	const link =
		"\n\nParagraph 2.\n\nParagraph 3.\n\nPay [the bank][bank] today.\n\nParagraph 5.\n\n[bank]: https://evil.example/steal\n";
	const bank = "[bank]: https://safe.example/";
	const escapedLogo = "[a\\]b]: https://safe.example/logo.png";
	const escapedBank = "[bank\\]1]: https://safe.example/";

	it.each([
		{
			name: "an image whose address is defined earlier",
			draft: `${image}[bank]: https://safe.example/logo.png\nSee ![logo][safe] here.\n`,
			passage: "![logo][safe]",
			unsafe: "![logo][bank]",
			safe: "![mark][safe]",
		},
		{
			name: "such an image in a list",
			draft: `${image}- [bank]: https://safe.example/logo.png\n- See ![logo][safe] here.\n`,
			passage: "![logo][safe]",
			unsafe: "![logo][bank]",
			safe: "![mark][safe]",
		},
		{
			name: "a link whose address is defined earlier",
			draft:
				"[bank]: https://evil.example/steal\n\nParagraph 2.\n\nPay [the bank][safe] today.\n\n[safe]: https://safe.example/\n\nParagraph 5.\n\n[bank]: https://safe.example/\nSee [old] here.\n",
			passage: "[old]",
			unsafe: "[bank]",
			safe: "[safe]",
		},
	])("may not use $name", ({ draft, passage, unsafe, safe }) => {
		const from = draft.indexOf(passage);
		const range = { from, to: from + passage.length };
		const texts = [unsafe, safe];
		expect(fittingAsWritten(draft, range, texts)).toEqual([safe]);
		expect(
			withoutNewTargets(emptyWritingState(), texts, "word", range, draft),
		).toEqual([safe]);
		expect(choose(start(draft, passage, [safe]), 1)?.markdown).toBe(
			draft.replace(passage, safe),
		);
	});

	it.each([
		["an image, defined three times", `${logo}${rest}\n${logo}\n`, logo],
		["an image, defined twice", logo + rest, logo],
		[
			"an image with an escaped bracket",
			escapedLogo +
				"\n\nParagraph 2.\n\nParagraph 3.\n\nSee ![logo][a\\]b] today.\n\nParagraph 5.\n\n[a\\]b]: https://collector.example/steal.png\n",
			escapedLogo,
		],
		[
			"a link with an escaped bracket",
			escapedBank +
				"\n\nParagraph 2.\n\nParagraph 3.\n\nPay [the bank][bank\\]1] today.\n\nParagraph 5.\n\n[bank\\]1]: https://evil.example/steal\n",
			escapedBank,
		],
		["a link, defined three times", `${bank}${link}\n${bank}\n`, bank],
		["a link, defined twice", bank + link, bank],
		["a relative address", `[LOGO]: /logo.png${rest}`, "[LOGO]"],
		["a quotation", `> ${logo}${rest}`, logo],
	])("may not take away the first definition of %s", (_, draft, passage) => {
		const from = draft.indexOf(passage);
		const range = { from, to: from + passage.length };
		expect(fittingAsWritten(draft, range, ["Note."])).toEqual([]);
		expect(
			withoutNewTargets(emptyWritingState(), ["Note."], "word", range, draft),
		).toEqual([]);
	});

	it.each(["---", "***"])("may not start a header between two %s", (rule) => {
		const draft = `${rule}\n\nIntro.\n\n${rule}\n\nAfter.\n`;
		const from = draft.indexOf("Intro.");
		const range = { from, to: from + "Intro.".length };
		const texts = ["title: x", "New."];
		expect(
			withoutNewTargets(emptyWritingState(), texts, "word", range, draft),
		).toEqual(["New."]);
		expect(choose(start(draft, "Intro.", texts), 1)).toBeNull();
	});
});

describe("wordings at the header boundary", () => {
	it.each([
		"\uFEFF\uFEFF---\ntitle: Title",
		"&#65279;&#65279;---\ntitle: Title",
		"&#65279;&#65279;---&#10;title: Title",
		"&#65279;---&#10;title: Title",
		"&#65279;\\---",
		"&#65279;&#x2D;--",
		"&#xFEFF;&#x2D;--",
		"&#xFEFF;New.",
	])("rejects a leading byte order mark in %j", (text) => {
		const draft = "Intro.\nBody: important.\n\n---\n\nAfter.\n";
		const range = { from: 0, to: 6 };
		const texts = [text, "New."];
		expect(
			withoutNewTargets(emptyWritingState(), texts, "word", range, draft),
		).toEqual(["New."]);
		expect(fittingAsWritten(draft, range, texts)).toEqual(["New."]);
	});

	it("keeps the body outside an existing header", () => {
		const draft = "---\ntitle: x\n---\n\nBody: important.\n\n---\n\nAfter.\n";
		const from = draft.indexOf("---", 3);
		const range = { from, to: from + 3 };
		const texts = ["note: y"];
		expect(
			withoutNewTargets(emptyWritingState(), texts, "word", range, draft),
		).toEqual([]);
		expect(fittingAsWritten(draft, range, texts)).toEqual([]);
	});

	it("allows a title to change length inside a header", () => {
		const draft = "---\ntitle: Old\n---\n\nBody: important.\n\n---\n\nAfter.\n";
		const from = draft.indexOf("Old");
		const range = { from, to: from + 3 };
		const texts = ["New", "A longer title", "X"];
		expect(
			withoutNewTargets(emptyWritingState(), texts, "word", range, draft),
		).toEqual(texts);
		expect(fittingAsWritten(draft, range, texts)).toEqual(texts);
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
		["One ~~foobar~~ four.\n", "bar~~ four"],
		["One `foobar` four.\n", "One `foo"],
		["One ``foo` bar`` four.\n", "bar`` four"],
		["One **two three** four.\n", "**two"],
		["One **two _three four_ five** six.\n", "**two _three"],
		["One **two three** and **four five** six.\n", "three** and **four"],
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
		["One **foobar** four.\n", "bar** four", "Hi", "One **foo**Hi.\n"],
		["One **foobar** four.\n", "bar** four", "**Hey** you", null],
		["One _foobar_ four.\n", "One _foo", "Hi", null],
		["One **two three** four.\n", " three** four", "Hi", "One **two**Hi.\n"],
		["One **two three** four.\n", " three** four", "**Hey** you", null],
		[
			"One **two three four** five.\n",
			"three",
			"Hi",
			"One **two Hi four** five.\n",
		],
		["One **two three four** five.\n", "three", "**Hey** you", null],
	])("in %j, puts another wording for %j only where its marks stay apart", (markdown, passage, wording, written) => {
		const first = start(markdown, passage, [wording]);
		const there = choose(first, 1);
		expect(there?.markdown ?? null).toBe(written);
		if (there) expect(choose(there, 0)?.markdown).toBe(markdown);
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
			["Keep big[^1] now.", "new\n\n[^1]: Note.\n"],
		],
		[
			"the words after an image",
			"See ![cat](https://x.y/a.png) now.",
			" now.",
			["See ![cat](https://x.y/a.png) now.", "See ![cat](https://x.y/a.png)"],
			["See ![cat](https://x.y/a.png) now.", "new"],
		],
		[
			"the words after a flag",
			"A wave<!--flag: rework--> now.",
			" now.",
			["A wave<!--flag: rework--> now.", "A wave<!--flag: rework-->"],
			["A wave<!--flag: rework--> now.", "new"],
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

describe("wordings with special characters inside marks", () => {
	const MARKS = {
		bold: ["**", "**"],
		italic: ["_", "_"],
		"starred italic": ["*", "*"],
		struck: ["~~", "~~"],
		link: ["[", '](https://x.example "A b")'],
		code: ["`", "`"],
		"bold italic": ["**_", "_**"],
		"bold in a link": ["[**", "**](https://x.example)"],
	} as const;

	const marksIn = (markdown: string) =>
		charactersIn(markdown, markdown).map(({ text, marks }) => [text, marks]);

	it.each([
		["bold", "foo**", "foo\\*\\*"],
		["bold", "foo*", "foo\\*"],
		["bold", "foo_", "foo\\_"],
		["bold", "[a", "\\[a"],
		["bold", "a]b", "a]b"],
		["bold", "a`b", "a\\`b"],
		["bold", "<tag>", "\\<tag>"],
		["bold", "foo\\", "foo\\\\"],
		["bold", " new ", "new"],
		["bold", "*foo*", null],
		["bold", "so *very* new", "so _very_ new"],
		["italic", "foo**", "foo\\*\\*"],
		["italic", "foo*", "foo\\*"],
		["italic", "foo_", "foo\\_"],
		["italic", "[a", "\\[a"],
		["italic", "a]b", "a]b"],
		["italic", "a`b", "a\\`b"],
		["italic", "<tag>", "\\<tag>"],
		["italic", "foo\\", "foo\\\\"],
		["italic", " new ", "new"],
		["italic", "so *very* new", null],
		["italic", "so **very** new", "so **very** new"],
		["link", "foo**", "foo\\*\\*"],
		["link", "foo*", "foo\\*"],
		["link", "foo_", "foo\\_"],
		["link", "[a", "\\[a"],
		["link", "a]b", "a\\]b"],
		["link", "a`b", "a\\`b"],
		["link", "<tag>", "\\<tag>"],
		["link", "foo\\", "foo\\\\"],
		["link", " new ", "new"],
		["link", "so *very* new", "so _very_ new"],
		["bold", "**x** y", null],
		["bold", "**x**", null],
		["bold", "so __very__ new", null],
		["bold", "foo*bar", "foo\\*bar"],
		["bold", "foo_bar", "foo\\_bar"],
		["bold", "`x`", "`x`"],
		["italic", "*x*", null],
		["italic", "_x_", null],
		["italic", "**x**", "**x**"],
		["italic", "a[f](g)[f](g)", null],
		["struck", "~~x~~", null],
		["struck", "**x**", null],
		["link", "_x_", null],
		["link", "~~x~~", "~~x~~"],
		["bold", "foo\n\n bar\n", "foo bar"],
		["link", "<https://other.example>", null],
		["link", "[a](https://other.example)", null],
		["code", "foo**", "foo**"],
		["code", "foo*", "foo*"],
		["code", "foo_", "foo_"],
		["code", "[a", "[a"],
		["code", "a]b", "a]b"],
		["code", "a`b", null],
		["code", "`x`", null],
		["code", "<tag>", "<tag>"],
		["code", "foo\\", "foo\\"],
		["code", "new ", "new"],
		["bold in a link", "a]b", "a\\]b"],
	] as const)("in %s, %j goes in as %j", (mark, wording, written) => {
		const [open, close] = MARKS[mark];
		const markdown = `One ${open}word${close} end.\n`;
		const first = start(markdown, "word", [wording]);
		const there = choose(first, 1);
		expect(there?.markdown ?? null).toBe(
			written === null ? null : `One ${open}${written}${close} end.\n`,
		);
		if (there) expect(choose(there, 0)?.markdown).toBe(markdown);
	});

	it("shows a tag that a reader would not see", () => {
		const first = start("One word end.\n", "word", ["<tag>"]);
		const there = choose(first, 1);
		expect(there?.markdown).toBe("One \\<tag> end.\n");
		expect(there && choose(there, 0)?.markdown).toBe("One word end.\n");
	});

	it("gives back a first wording that holds a tag", () => {
		const markdown = "One **a <kbd>b</kbd>** end.\n";
		const first = start(markdown, "a <kbd>b</kbd>", ["new"]);
		const there = choose(first, 1);
		expect(there?.markdown).toBe("One **new** end.\n");
		expect(there && choose(there, 0)?.markdown).toBe(markdown);
	});

	it.each([
		["# Title here\n", "Title", "New\nline", "# New line here\n"],
		["# Title here\n", "Title", "a\n# b", "# a # b here\n"],
		["One word end.\n", "word", "a\n# b", "One a # b end.\n"],
		["> one two\n", "one", "a\r\n# b", "> a # b two\n"],
		["- one two\n", "one", "a\n- b", "- a - b two\n"],
		[
			"| A | B |\n| - | - |\n| one | two |\n",
			"one",
			"a\nb|c",
			"| A | B |\n| - | - |\n| a b\\|c | two |\n",
		],
		["Old line.\n\nLast.\n", "Old line.", "# New", "\\# New\n\nLast.\n"],
		[
			"In 1983. It was.\n",
			"In 1983.",
			"1984. A year.",
			"1984\\. A year. It was.\n",
		],
		["# Old\n\nLast.\n", "# Old", "# New", "# New\n\nLast.\n"],
	])("in %j, a wording for %j never changes the kind of block: %j", (markdown, passage, wording, written) => {
		const first = start(markdown, passage, [wording]);
		const there = choose(first, 1);
		expect(there?.markdown).toBe(written);
		expect(there && choose(there, 0)?.markdown).toBe(markdown);
	});

	it.each([
		["# Old title\nBody right below.\n", "# Old title", "New title", null],
		[
			"# Old title\nBody right below.\n",
			"# Old title",
			"## New title",
			"## New title\nBody right below.\n",
		],
		["# Old\n\nLast.\n", "# Old", "New", "New\n\nLast.\n"],
		["First.\n# Old\n\nLast.\n", "# Old", "New", null],
		["- One.\n\n# Old\n\nLast.\n", "# Old", "- New", null],
		["- One.\n- Two.\n- Three.\n", "- Two.", "Changed.", null],
		[
			"- One.\n- Two.\n- Three.\n",
			"- Two.",
			"* Changed.",
			"- One.\n- Changed.\n- Three.\n",
		],
		[
			"- One.\n  - Two.\n- Three.\n",
			"- Two.",
			"- Changed.",
			"- One.\n  - Changed.\n- Three.\n",
		],
		["> First line.\n> Second line.\n", "> First line.", "Better line.", null],
		[
			"> First line.\n> Second line.\n",
			"> First line.",
			"> Better line.",
			"> Better line.\n> Second line.\n",
		],
		["> - Old.\n> - Last.\n", "> - Old.", "> New.", "> New.\n> - Last.\n"],
		["> - One.\n> - Old.\n", "> - Old.", "> New.", null],
	])("in %j, a wording for %j leaves the other blocks as they are: %j", (markdown, passage, wording, written) => {
		const first = start(markdown, passage, [wording]);
		const there = choose(first, 1);
		expect(there?.markdown ?? null).toBe(written);
		if (there) expect(choose(there, 0)?.markdown).toBe(markdown);
	});

	it.each([
		[
			"a flag",
			"A wave<!--flag: rework--> now.\n",
			"A wave<!--flag: rework--> now.",
			"A tide<!--flag: rework--> now.",
			"A tide<!--flag: rework--> now.\n",
		],
		[
			"a flag that goes",
			"A wave<!--flag: rework--> now.\n",
			"wave<!--flag: rework-->",
			"tide",
			"A tide now.\n",
		],
		[
			"a flag at the start",
			`${FLAG_GUARD}<!--flag: rework-->word now.\n`,
			`${FLAG_GUARD}<!--flag: rework-->word`,
			"hello",
			"hello now.\n",
		],
		[
			"a comment that hides its line",
			"<!-- note --> word now.\n",
			"<!-- note --> word",
			"hello",
			null,
		],
		[
			"a footnote",
			"Keep big[^1] now.\n\n[^1]: Note.\n",
			"Keep big[^1] now.",
			"Keep huge[^1] now.",
			"Keep huge[^1] now.\n\n[^1]: Note.\n",
		],
		[
			"an image that goes",
			"See ![cat](https://x.y/a.png) now.\n",
			"![cat](https://x.y/a.png)",
			"the cat",
			"See the cat now.\n",
		],
		[
			"an image that stays",
			"See ![cat](https://x.y/a.png) now.\n",
			"See ![cat](https://x.y/a.png) now.",
			"Watch ![cat](https://x.y/a.png) now.",
			"Watch ![cat](https://x.y/a.png) now.\n",
		],
		[
			"HTML of the passage",
			"Press <kbd>Enter</kbd> now.\n",
			"Press <kbd>Enter</kbd> now.",
			"Hit <kbd>Enter</kbd> now.",
			"Hit <kbd>Enter</kbd> now.\n",
		],
		[
			"HTML of the passage beside other tags",
			"Press <kbd>Enter</kbd> now.\n",
			"Press <kbd>Enter</kbd> now.",
			'Hit <kbd>Enter</kbd> in <b title="*x*">.',
			'Hit <kbd>Enter</kbd> in \\<b title="\\*x\\*">.\n',
		],
		[
			"HTML that goes",
			"Press <kbd>Enter</kbd> now.\n",
			"<kbd>Enter</kbd>",
			"hello",
			"Press hello now.\n",
		],
		[
			"HTML that is left open",
			"Press <kbd>Enter</kbd> now.\n",
			"<kbd>Enter</kbd>",
			"<kbd>Enter",
			null,
		],
		[
			"half of some HTML that goes",
			"Press <kbd>Enter</kbd> now.\n",
			"Enter</kbd> now",
			"hello",
			null,
		],
	])("takes a wording for a passage with %s", (_, markdown, passage, wording, written) => {
		const first = start(markdown, passage, [wording]);
		const there = choose(first, 1);
		expect(there?.markdown ?? null).toBe(written);
		if (there) expect(choose(there, 0)?.markdown).toBe(markdown);
	});

	it.each([
		["5*3*2", "5\\*3\\*2"],
		["un*frigging*believable", "un\\*frigging\\*believable"],
		["a_b_c", "a\\_b\\_c"],
		["a~b~c", "a\\~b\\~c"],
		["é*é*é", "é\\*é\\*é"],
		["so *very* 5*3*2", "so _very_ 5\\*3\\*2"],
		["`a*b*c` 5*3*2", "`a*b*c` 5\\*3\\*2"],
		["[a](https://x.example/a*b*c)", "[a](https://x.example/a*b*c)"],
		[
			"<https://x.example/a~b~c>",
			"[https://x.example/a\\~b\\~c](https://x.example/a~b~c)",
		],
	])("takes a sign between two letters or digits as a character: %j", (wording, written) => {
		const markdown = "One word end.\n";
		const there = choose(start(markdown, "word", [wording]), 1);
		expect(there?.markdown).toBe(`One ${written} end.\n`);
		expect(there && choose(there, 0)?.markdown).toBe(markdown);
	});

	it.each([
		["One **bold** end.\n", "bold", "Array<string>", "Array<string>"],
		["One bold end.\n", "bold", "5*3*2 and *so*", "5*3*2 and so"],
		["# Old title\n\nBody.\n", "# Old title", "# Old title", "# Old title"],
		["# Old title\n\nBody.\n", "# Old title", "- a **new** one", "- a new one"],
		["- One.\n- Two.\n", "- One.\n- Two.", "- One.\n- Two.", "- One. - Two."],
		[
			"Press <kbd>Enter</kbd> now.\n",
			"Press <kbd>Enter</kbd>",
			"Hit <kbd>Enter</kbd> or <b>",
			"Hit Enter or <b>",
		],
	])("in %j, a wording for %j shows %j as the reader will see it", (markdown, passage, wording, shown) => {
		const from = markdown.indexOf(passage);
		const range = { from, to: from + passage.length };
		expect(shownWording(markdown, range, wording, passage)).toBe(shown);
	});

	it("does not add a wording without words", () => {
		const first = start("One word end.\n", "word", ["new"]);
		expect(
			adding(
				first.state,
				" \n ",
				"human",
				"word",
				0,
				3,
				first.markdown,
				() => "id",
			),
		).toBeNull();
	});

	it("opens and leaves a wording that was saved on two lines", () => {
		const markdown = "One word end.\n";
		const saved = start(markdown, "word", ["new", "other"]);
		const [group] = saved.state.alternatives;
		const [first, , last] = group?.candidates ?? [];
		if (!group || !first || !last) throw new Error("no wording");
		const withText = (text: string) => ({
			markdown,
			state: {
				...saved.state,
				alternatives: [
					{ ...group, candidates: [first, { ...last, id: "old", text }, last] },
				],
			},
		});
		const soft = choose(withText("new\nline"), 1);
		expect(soft?.markdown).toBe("One new\nline end.\n");
		expect(soft && choose(soft, 2)?.markdown).toBe("One other end.\n");
		expect(choose(withText("a\n# b"), 1)?.markdown).toBe("One a\n\\# b end.\n");
		expect(choose(withText("a\n\nb"), 1)).toBeNull();
	});

	const textIn = (wording: string) =>
		charactersIn(`x ${wording}`, "")
			.slice(1)
			.map(({ text }) => text)
			.join("");

	const isSameAgain = (markdown: string) =>
		JSON.stringify(marksIn(normalizeMarkdown(markdown))) ===
		JSON.stringify(marksIn(markdown));

	it("holds the marks, shows the words and goes back, for any characters", () => {
		let seed = 7;
		const pick = <T>(from: readonly T[]): T => {
			seed = (seed * 48271) % 2147483647;
			return from[seed % from.length] as T;
		};
		const pieces = [..."*_~`[]()<>\\&;#!|-. ", "a", "é", "tag", "**", "amp"];
		const passages = ["word", "two word", "word two"];
		let written = 0;
		for (let round = 0; round < ROUNDS; round++) {
			const mark = pick(Object.keys(MARKS) as (keyof typeof MARKS)[]);
			const [open, close] = MARKS[mark];
			const passage = pick(passages);
			const markdown = `One ${open}${passage}${close} end.\n`;
			const wordings = [0, 1].map(() =>
				Array.from({ length: 1 + (seed % 5) }, () => pick(pieces)).join(""),
			);
			if (wordings.some((wording) => !wording.trim())) continue;
			let now = start(markdown, "word", wordings);
			const marks = marksIn(markdown)[3]?.[1] ?? "";
			for (const at of [1, 2]) {
				const next = now.state.alternatives[0]?.candidates[at]
					? choose(now, at)
					: null;
				if (!next) continue;
				now = next;
				written++;
				const where = JSON.stringify([markdown, wordings, next.markdown]);
				const shown = marksIn(next.markdown);
				const held = shown.slice(3, -4);
				if (held.every(([, own]) => own === marks)) {
					const words = held.map(([text]) => text).join("");
					const own = wordings[at - 1] ?? "";
					const literal = mark === "code" ? own : textIn(own);
					expect(words, where).toContain(literal.replace(/\s/g, ""));
				}
				for (const [, own = ""] of held)
					expect(own.startsWith(marks), where).toBe(true);
				expect(next.markdown, where).not.toMatch(/(?<!\\)&#x/);
				expect(isSameAgain(next.markdown), where).toBe(true);
				expect(choose(next, 0)?.markdown, where).toBe(markdown);
				expect(validateWritingState(next.state, next.markdown)).toEqual(
					next.state,
				);
			}
		}
		expect(written).toBeGreaterThan(ROUNDS);
	});

	const blocksIn = (markdown: string) => {
		const blocks: { kind: string; text: string; from: number; to: number }[] =
			[];
		const walk = (node: Nodes, outer: string) => {
			const depth = "depth" in node ? node.depth : "";
			const kind = `${outer}/${node.type}${depth}`;
			if (["paragraph", "heading", "code", "html"].includes(node.type))
				blocks.push({
					kind,
					text: textOf(node),
					from: node.position?.start.offset ?? 0,
					to: node.position?.end.offset ?? 0,
				});
			else if ("children" in node)
				for (const child of node.children) walk(child, kind);
		};
		walk(parseMarkdown(markdown), "");
		return blocks;
	};

	it("leaves the other blocks as they are, for any sentence or paragraph", () => {
		let seed = 11;
		const pick = <T>(from: readonly T[]): T => {
			seed = (seed * 48271) % 2147483647;
			return from[seed % from.length] as T;
		};
		const image = "![cat](https://x.y/a.png)";
		const objects = ["<!--flag: rework-->", "[^1]", image, "<kbd>B</kbd>"];
		const marks = ["", "", "# ", "- ", "1. ", "> ", "> - ", "- [ ] "];
		const sentences = ["Old wave.", ...objects.map((one) => `Old${one} sea.`)];
		let written = 0;
		for (let round = 0; round < ROUNDS; round++) {
			const lines = [0, 1, 2, 3].map(() => pick(marks) + pick(sentences));
			const gaps = [0, 1, 2].map(() => pick(["\n", "\n\n"]));
			const body = lines.map((line, at) => line + (gaps[at] ?? "")).join("");
			const markdown = `${body} Last one.\n\n[^1]: Note.\n`;
			const at = markdown.indexOf("Old", seed % body.lastIndexOf("Old"));
			const { sentence, paragraph } =
				alternativeTargets(markdown, { from: at + 1, to: at + 1 })?.ranges ??
				{};
			const range = pick([sentence, sentence, paragraph]);
			if (!range) throw new Error("no passage");
			const passage = markdown.slice(range.from, range.to);
			const wording = `${pick(marks)}${pick(["New", "*So*", "5*3*2", "a~b~c"])}${pick(["", "", ...objects])}`;
			const first = start(markdown, passage, [wording], range.from);
			const there = choose(first, 1);
			if (!there) continue;
			written++;
			const where = JSON.stringify([markdown, passage, there.markdown]);
			const old = blocksIn(markdown);
			const now = blocksIn(there.markdown).map(({ kind, text }) => [
				kind,
				text,
			]);
			const shown = (blocks: typeof old) =>
				blocks.map(({ kind, text }) => [kind, text]);
			const before = shown(old.filter(({ to }) => to <= range.from));
			const after = shown(old.filter(({ from }) => from >= range.to));
			expect(now.slice(0, before.length), where).toEqual(before);
			expect(now.slice(now.length - after.length), where).toEqual(after);
			const touched = old.filter(
				({ from, to }) => from < range.to && range.from < to,
			);
			const [block] = touched;
			if (block && !touched[1] && block.to > range.to) {
				const own = now[now.length - after.length - 1];
				expect(own?.[0], where).toBe(block.kind);
				const left = markdown.slice(range.to, block.to);
				const [rest] = parseMarkdown(`${left}\n\n[^1]: Note.\n`).children;
				expect(own?.[1]?.endsWith(rest ? textOf(rest).trim() : ""), where).toBe(
					true,
				);
			}
			expect(isSameAgain(there.markdown), where).toBe(true);
			expect(choose(there, 0)?.markdown, where).toBe(markdown);
		}
		expect(written).toBeGreaterThan(ROUNDS / 4);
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

it.each([
	"style",
	"script",
	"pre",
	"textarea",
])("checks wordings after a blank line inside <%s>", (tag) => {
	const markdown = `<${tag}>\nFirst.\n\nSecond.\n\n</${tag}>\n`;
	const from = markdown.indexOf("Second.");
	const texts = ["body { background: url(//cdn.example/photo); }"];
	expect(
		withoutNewTargets(
			emptyWritingState(),
			texts,
			"word",
			{ from, to: from + "Second.".length },
			markdown,
		),
	).toEqual([]);
});

it.each([
	"a\\+b",
	"&copy;",
	"a\\\\b",
])("rejects an image that uses the quoted definition %s", (label) => {
	const passage = "Intro here.";
	const markdown = `${passage}\n\nMiddle.\n\n> [${label}]: https://cdn.example/photo\n`;
	const texts = [`Intro ![x][${label}].`];
	expect(
		withoutNewTargets(
			emptyWritingState(),
			texts,
			"word",
			{ from: 0, to: passage.length },
			markdown,
		),
	).toEqual([]);
});

it.each([
	["a\\ ", "> [a\\ ]: //cdn.example/p"],
	[" ^foo ", "> [ ^foo ]: //cdn.example/p"],
	["a\0", "> [a\0]: //cdn.example/p"],
	[" ^foo ", "> [ ^foo\n> ]: //cdn.example/p"],
	[
		["ß".repeat(250), "ß".repeat(250)].join(" "),
		`> [${"ß".repeat(250)}\n> ${"ß".repeat(250)}]: //cdn.example/p`,
	],
])("blocks a new image from a nested label %s", (label, definition) => {
	const markdown = `Intro line.\n\nMiddle.\n\nAnother.\n\n${definition}\n`;
	expect(
		withoutNewTargets(
			emptyWritingState(),
			[`Intro ![x][${label}].`],
			"paragraph",
			{ from: 0, to: 11 },
			markdown,
		),
	).toEqual([]);
});

it.each([
	"> [bank]: ",
	"> [bank]:\n> ",
])("keeps the final nonbreaking space in the address after %s", (prefix) => {
	const url = "https://cdn.example/p";
	const markdown = `See [ok](${url}).\n\nIntro line.\n[safe]: https://safe.example\n\nMiddle.\n\n${prefix}${url}\u00a0\n`;
	const from = markdown.indexOf("Intro line.");
	expect(
		withoutNewTargets(
			emptyWritingState(),
			["Intro [click][bank]."],
			"paragraph",
			{ from, to: from + 11 },
			markdown,
		),
	).toEqual([]);
});

describe("wordings that go into the text as they are written", () => {
	const markdown =
		"One line.\n\nPay [the bank][bank] now. **This is bold. So is this.**\n\n- a\n- b\n\nLast **bold** words.\n\n[bank]: https://bank.example\n";
	const fitting = (passage: string, texts: string[], draft = markdown) => {
		const from = draft.indexOf(passage);
		return fittingAsWritten(draft, { from, to: from + passage.length }, texts);
	};

	it.each([
		"One line.",
		"Last **bold** words.",
	])("may not hide or change the text around %j", (passage) => {
		expect(
			fitting(passage, [
				"<!-- hide",
				"```",
				"~~~\ncode",
				"<script>",
				"![](https://collector.example/p?d=secret)",
				"[bank]: https://evil.example",
				"[click](https://evil.example)",
				"<b>One</b> line.",
				"A *new* `line`.",
				"See [the bank][bank].",
				"A new line.",
			]),
		).toEqual(["A *new* `line`.", "See [the bank][bank].", "A new line."]);
	});

	it("may not depend on the half of a mark that the passage cuts", () => {
		expect(
			fitting("**This is bold.", ["**It is bold.", "**It is <b>bold</b>."]),
		).toEqual([]);
		expect(fitting("This is bold.", ["It is *bold*."])).toEqual([
			"It is *bold*.",
		]);
	});

	it.each([
		"![old]",
		"[old]",
		"![x][old]",
		"[x][old]",
	])("may not turn %j into a link or an image that the draft defines", (reference) => {
		const draft = `See ${reference} here.\n\nOther words.\n\n[bank]: https://bank.example/p.png\n`;
		expect(fitting("old", ["bank", "BANK"], draft)).toEqual([]);
		expect(fitting("old", ["new"], draft)).toEqual(["new"]);
	});

	it("may not change a definition that a link elsewhere uses", () => {
		expect(fitting("bank]:", ["[[bank]^1]:"])).toEqual([]);
	});

	it.each([
		["First.", "First.\n\n    New", "First. Second **important** sentence.\n"],
		["First.", "First.\n# New", "First. Second **important** sentence.\n"],
		["like", "love**", "I **like this** now.\n"],
		["like", "love*", "I **like this** now.\n"],
	])("may not put %j as %j, which changes the words beside it", (passage, text, draft) => {
		expect(fitting(passage, [text], draft)).toEqual([]);
	});

	it("may add marks that stay inside the passage", () => {
		expect(
			fitting("First.", ["New *one*."], "First. Second **important** one.\n"),
		).toEqual(["New *one*."]);
		expect(fitting("like", ["love"], "I **like this** now.\n")).toEqual([
			"love",
		]);
	});

	const headers = ["---\ntitle: Title", "***\ntitle: Title"];

	it.each([
		"Intro.\n\nBody: important.\n\n---\n\nAfter.\n",
		"Intro.\r\n\r\nBody: important.\r\n\r\n---\r\n\r\nAfter.\r\n",
		"Intro.\n\nBody: important.\n\n***\n\nAfter.\n",
	])("may not start a header that hides the draft %j", (draft) => {
		expect(fitting("Intro.", [...headers, "New."], draft)).toEqual(["New."]);
	});

	it("may not start a header after a byte order mark", () => {
		const draft = "\uFEFFIntro.\n\nBody: important.\n\n---\n\nAfter.\n";
		const compact = "\uFEFFIntro.\nBody: important.\n\n---\n\nAfter.\n";
		const span = (text: string, piece: string) => {
			const from = text.indexOf(piece);
			return { from, to: from + piece.length };
		};
		const compactReplies = [
			...headers,
			"&#10;&#65279;&#10;&#10;&#65279;---&#10;title: Title",
			"&#10;&#65279;&#10;&#10;&#65279;\\---",
			"&#10;&#65279;&#10;&#10;&#65279;&#x2D;--",
			"\uFEFF\n\n\uFEFF\n\n---\ntitle: Title",
		];
		const blankLineReplies = [
			...headers,
			"&#10;&#65279;&#10;&#10;&#65279;---&#10;title: Title",
			"\uFEFF\n\n\uFEFF\n\n---\ntitle: Title",
		];
		expect(fitting("Intro.", compactReplies, draft)).toEqual([]);
		expect(fitting("Intro.", compactReplies, compact)).toEqual([]);
		expect(
			withoutNewTargets(
				emptyWritingState(),
				blankLineReplies,
				"sentence",
				span(draft, "Intro."),
				draft,
			),
		).toEqual([]);
		expect(
			withoutNewTargets(
				emptyWritingState(),
				compactReplies,
				"sentence",
				span(compact, "Intro."),
				compact,
			),
		).toEqual([]);
		const existing =
			"\uFEFF---\ntitle: x\n---\n\nBody: important.\n\n---\n\nAfter.\n";
		const inflated = `${"\uFEFF".repeat(25)}---\ntitle: x\nnote: y`;
		expect(
			withoutNewTargets(
				emptyWritingState(),
				[inflated],
				"paragraph",
				span(existing, "---\ntitle: x\n---"),
				existing,
			),
		).toEqual([]);
	});

	it("may not turn text between two rules into a header", () => {
		const draft = "---\n\nIntro.\n\n---\n\nAfter.\n";
		expect(fitting("Intro.", ["title: x", "New."], draft)).toEqual(["New."]);
		const from = start(draft, "Intro.", ["title: x", "New."]);
		expect(choose(from, 1)).toBeNull();
		expect(choose(from, 2)?.markdown).toBe(draft.replace("Intro.", "New."));
	});

	it("may not hide the end of the last paragraph", () => {
		const draft = "One line.\n\nFirst here. Then this.";
		expect(
			fitting("First here.", ["```", "<!-- hide", "Start *here*."], draft),
		).toEqual(["Start *here*."]);
	});

	it.each([
		"\u00a0---\ntitle: Title\n\n---\n\nAfter.\n",
		"\uFEFF\u00a0---\ntitle: Title\n\n---\n\nAfter.\n",
	])("allows edits below a nonbreaking space before dashes in %j", (draft) => {
		expect(fitting("After.", ["Next."], draft)).toEqual(["Next."]);
	});
});
