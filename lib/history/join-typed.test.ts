import { describe, expect, it } from "vitest";

import { normalizeMarkdown } from "@/lib/markdown";
import { joinTyped } from "./join-typed";

const TABLE = "| A | B |\n| - | - |\n| 1 | 2 |\n";

/** The page before, then with the other window's text, then with this window's text. */
type Case = [name: string, base: string, theirs: string, typed: string];

function join(base: string | null, theirs: string, typed: string) {
	const { markdown, isTheirTextReplaced } = joinTyped(base, theirs, typed);
	expect(markdown.isWellFormed()).toBe(true);
	expect(normalizeMarkdown(markdown)).toBe(markdown);
	return { markdown, isTheirTextReplaced };
}

describe("both insertions at one place stay, the other window's first", () => {
	it.each<[...Case, joined: string]>([
		["sentences", "One.\n", "One. Two.\n", "One. Six.\n", "One. Two. Six.\n"],
		["words", "a b\n", "a one b\n", "a two b\n", "a one two b\n"],
		[
			"words in a list item",
			"- a\n",
			"- a two\n",
			"- a six\n",
			"- a two six\n",
		],
		["the first text of a page", "", "Two\n", "Six\n", "Two\n\nSix\n"],
		[
			"paragraphs",
			"One\n\nEnd\n",
			"One\n\nTwo\n\nEnd\n",
			"One\n\nSix\n\nTen\n\nEnd\n",
			"One\n\nTwo\n\nSix\n\nTen\n\nEnd\n",
		],
		[
			"words that end in a space",
			"x&#x20;\n",
			"x two\n",
			"x six&#x20;\n",
			"x two six&#x20;\n",
		],
		[
			"a paragraph that ends in a space",
			"",
			"Two\n",
			"Six&#x20;\n",
			"Two\n\nSix&#x20;\n",
		],
		[
			"two lines around a paragraph",
			"One: a.\n\nTwo.\n",
			"---\n\nOne: a.\n\nTwo.\n",
			"One: a.\n\n---\n\nTwo.\n",
			"---\n\nOne: a.\n\n---\n\nTwo.\n",
		],
		["whole emoji", "Hi\n", "Hi 👋🏽\n", "Hi 👩‍💻\n", "Hi 👋🏽 👩‍💻\n"],
		[
			"Japanese, with no space",
			"今日\n",
			"今日は晴れ。\n",
			"今日明日は雨。\n",
			"今日は晴れ。明日は雨。\n",
		],
	])("%s", (_name, base, theirs, typed, joined) => {
		expect(join(base, theirs, typed)).toEqual({
			markdown: joined,
			isTheirTextReplaced: false,
		});
	});
});

describe("this window's text stays whole and the notice is due", () => {
	const fence = (body: string) => `\`\`\`js\n${body}\n\`\`\`\n`;

	it.each<Case>([
		["table rows", TABLE, `${TABLE}| 3 | a |\n`, `${TABLE}| 4 | b |\n`],
		["code blocks", "", fence("const a = 1;"), fence("const b = 2;")],
		[
			"lines of code",
			fence("x();"),
			fence("x();\nconst a = 1;"),
			fence("x();\nlet b = 2;"),
		],
		[
			"frontmatter",
			"",
			"---\ntitle: Alpha\n---\n\nHello.\n",
			"---\ntitle: Beta\n---\n\nWorld.\n",
		],
		["ordered items", "1. a\n", "1. a\n2. b\n", "1. a\n2. c\n"],
		["bullets", "- a\n", "- a\n- Buy milk\n", "- a\n- Buy eggs\n"],
		["tasks", "- [x] a\n", "- [x] a\n- [x] b\n", "- [x] a\n- [x] c\n"],
		["quoted lines", "> a\n", "> a\n> The sun.\n", "> a\n> The moon.\n"],
		["headings", "", "# Two\n", "# Six\n"],
		[
			"links",
			"See\n",
			"See [docs](https://a.com)\n",
			"See [docs](https://b.com)\n",
		],
		[
			"the end of one link",
			"[a](https://a.com)\n",
			"[a](https://a.com/x)\n",
			"[a](https://a.com/y)\n",
		],
		["bold text", "See\n", "See **big cat**\n", "See **big dog**\n"],
		["inline code", "Run\n", "Run `git status`\n", "Run `git diff`\n"],
		["the end of one word", "Sta\n", "Start\n", "Stay\n"],
		["a word the other goes on after", "Sta\n", "Sta six\n", "Start\n"],
		["one changed word", "One cat.\n", "One dog.\n", "One cow.\n"],
		["text after words taken out here", "One two\n", "One two six\n", "One\n"],
		["text after words taken out there", "One two\n", "One\n", "One two six\n"],
		["a word taken out here", "The cat.\n", "The uncat.\n", "The .\n"],
		["an ending", "cat\n", "cat's\n", "cats\n"],
		["a hyphen", "co\n", "co-op\n", "cow\n"],
		["words that start the same", "x\n", "x one two\n", "x one six\n"],
		[
			"words that end the same",
			"We should&#x20;\n",
			"We should never ship\n",
			"We should ship\n",
		],
		[
			"sentences that end the same",
			"Start.\n",
			"Start. Yes, ship it today.\n",
			"Start. Ship it today.\n",
		],
		[
			"paragraphs that end the same",
			"Intro.\n",
			"Intro.\n\nAlice went home.\n",
			"Intro.\n\nBob went home.\n",
		],
		["only a space here", "x\n", "x two\n", "x&#x20;\n"],
		[
			"only a paragraph break there",
			"One.\nTwo.\n",
			"One.\n\nTwo.\n",
			"One.\nMore Two.\n",
		],
		[
			"only an indent there",
			fence("if (x)\nrun();"),
			fence("if (x)\n    run();"),
			fence("if (x)\n// note\nrun();"),
		],
		[
			"the same word before two kinds of break",
			"One.\nTwo.\n",
			"One.\nAlpha\n\nTwo.\n",
			"One.\nAlpha\nTwo.\n",
		],
		[
			"a paragraph here whose word goes on there",
			"Start.\n\nEnd.\n",
			"Start.\n\nHello world End.\n",
			"Start.\n\nHello\n\nEnd.\n",
		],
		["a written-out space in code", fence("a"), fence("a&#x20;"), fence("a b")],
		[
			"words on a line of code",
			fence("return "),
			fence("return alpha"),
			fence("return beta"),
		],
		[
			"a frontmatter value",
			"---\npublished: \n---\n\nBody.\n",
			"---\npublished: true\n---\n\nBody.\n",
			"---\npublished: false\n---\n\nBody.\n",
		],
		[
			"the end of a frontmatter title",
			"---\ntitle: My\n---\n\nBody.\n",
			"---\ntitle: My Essay\n---\n\nBody.\n",
			"---\ntitle: My Novel\n---\n\nBody.\n",
		],
		[
			"words in HTML",
			'<div class="a">hi</div>\n',
			'<div class="a b">hi</div>\n',
			'<div class="a c">hi</div>\n',
		],
		[
			"words in inline code",
			"Run `cmd`\n",
			"Run `cmd foo`\n",
			"Run `cmd bar`\n",
		],
		[
			"two lines that would make a paragraph frontmatter",
			"preview: One.\n\nTwo.\n",
			"---\n\npreview: One.\n\nTwo.\n",
			"preview: One.\n\n---\n\nTwo.\n",
		],
		["an accent", "cafe\n", "cafes\n", "cafe\u0301\n"],
		[
			"a letter after an accent",
			"cafe\u0301\n",
			"cafe\u0301s\n",
			"cafe\u0301r\n",
		],
		["a vowel sign", "कम\n", "कमल\n", "कमा\n"],
		["an Arabic mark", "كتب\n", "كتب\u064e\n", "كتبت\n"],
		["a skin tone", "Hi 👋\n", "Hi 👋🏽\n", "Hi 👋🏿\n"],
		["a joined emoji", "Hi 👩\n", "Hi 👩‍💻\n", "Hi 👩‍🎨\n"],
		["half a flag", "Go 🇺\n", "Go 🇺🇸\n", "Go 🇺🇰\n"],
		[
			"a paragraph where this window goes on with a sentence and starts another",
			"One.\n",
			"One.\n\nTheirs.\n",
			"One. Mine.\n\nNew.\n",
		],
		["one Japanese word", "テスト\n", "テストー\n", "テストです\n"],
		[
			"an empty paragraph both typed in",
			"One.\n\n<br />\n\nLast.\n",
			"One.\n\ntwo\n\nLast.\n",
			"One.\n\nsix\n\nLast.\n",
		],
	])("%s", (_name, base, theirs, typed) => {
		expect(join(base, theirs, typed)).toEqual({
			markdown: typed,
			isTheirTextReplaced: true,
		});
	});

	it("emoji on a line that is too long to compare by word", () => {
		const line = (word: string) =>
			Array.from({ length: 600 }, (_, i) => `${word}${i}`).join(" ");
		const page = (first: string, emoji: string, last: string) =>
			`${line(first)}\n\nHi ${emoji}\n\n${line(last)}\n`;
		expect(
			join(
				page("a", "😀", "c"),
				page("b", "🚀😀", "c"),
				page("a", "🔥😀", "d"),
			),
		).toEqual({ markdown: page("b", "🔥😀", "d"), isTheirTextReplaced: true });
	});

	it("text with no shared version", () => {
		expect(join(null, "Theirs.\n", "Mine.\n")).toEqual({
			markdown: "Mine.\n",
			isTheirTextReplaced: true,
		});
	});
});

describe("text that one window already has from the other", () => {
	it.each<[...Case, joined: string]>([
		["the same words", "x\n", "x one\n", "x one\n", "x one\n"],
		[
			"the same words and a space",
			"x\n",
			"x one\n",
			"x one&#x20;\n",
			"x one&#x20;\n",
		],
		["more words there", "x\n", "x one two\n", "x one\n", "x one two\n"],
		["more words here", "x\n", "x one\n", "x one two\n", "x one two\n"],
	])("%s: shows it once", (_name, base, theirs, typed, joined) => {
		expect(join(base, theirs, typed)).toEqual({
			markdown: joined,
			isTheirTextReplaced: false,
		});
	});
});

describe("changes in different places both stay", () => {
	it.each<[...Case, joined: string]>([
		[
			"a title there and a sentence here",
			"One.\n",
			"---\ntitle: Mine\n---\n\nOne.\n",
			"One. Two.\n",
			"---\ntitle: Mine\n---\n\nOne. Two.\n",
		],
		[
			"a sentence and a list item",
			"One.\n\n- a\n",
			"One. Two.\n\n- a\n",
			"One.\n\n- a\n- b\n",
			"One. Two.\n\n- a\n- b\n",
		],
		[
			"the rest of a sentence here and a paragraph below it there",
			"One.\n",
			"One.\n\nTheirs.\n",
			"One. Mine\n",
			"One. Mine\n\nTheirs.\n",
		],
		[
			"the rest of a sentence there and a table below it here",
			"One.\n\nEnd.\n",
			"One. Theirs\n\nEnd.\n",
			`One.\n\n${TABLE}\nEnd.\n`,
			`One. Theirs\n\n${TABLE}\nEnd.\n`,
		],
		[
			"a paragraph above and the start of a sentence below it",
			"One.\n\nTwo.\n",
			"One.\n\nNew.\n\nTwo.\n",
			"One.\n\nMy Two.\n",
			"One.\n\nNew.\n\nMy Two.\n",
		],
	])("%s", (_name, base, theirs, typed, joined) => {
		expect(join(base, theirs, typed)).toEqual({
			markdown: joined,
			isTheirTextReplaced: false,
		});
	});
});
