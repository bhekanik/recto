import { describe, expect, it } from "vitest";

import {
	composeFrontmatter,
	type DocumentMeta,
	EMPTY_META,
	splitFrontmatter,
} from "@/lib/markdown/frontmatter";
import fixture from "@/packages/editor-fixtures/header.json";
import { countWords } from "./count-words";
import { deriveTitleFromMarkdown } from "./derive-title";

const BODY = `## Section\n\nA paragraph with **bold** and a list:\n\n- one\n- two\n`;

describe("splitFrontmatter / composeFrontmatter", () => {
	it("splits title + subtitle from frontmatter and strips the block", () => {
		const md = `---\ntitle: A Day in My Life\nsubtitle: What my days look like\n---\n\n${BODY}`;
		const { meta, body } = splitFrontmatter(md);
		expect(meta.title).toBe("A Day in My Life");
		expect(meta.subtitle).toBe("What my days look like");
		expect(body.startsWith("---")).toBe(false);
		expect(body).toContain("## Section");
	});

	it("returns empty meta and untouched body when there is no frontmatter", () => {
		const { meta, body, frontmatter } = splitFrontmatter(BODY);
		expect(meta).toEqual({
			title: "",
			subtitle: "",
			subject: "",
			preview: "",
			lang: "",
		});
		expect(frontmatter).toBe("");
		expect(body).toBe(BODY);
	});

	it("emits no frontmatter block when meta fields and extra are empty", () => {
		const composed = composeFrontmatter(
			{ title: "", subtitle: "", subject: "", preview: "", lang: "" },
			BODY,
		);
		expect(composed.startsWith("---")).toBe(false);
		expect(composed).toContain("## Section");
	});

	it("round-trips values through compose → split (identity on meta + body)", () => {
		const meta: DocumentMeta = {
			title: "Recto: a studio",
			subtitle: 'He said "hello" — then left',
			subject: "",
			preview: "",
			lang: "",
		};
		const composed = composeFrontmatter(meta, BODY);
		const round = splitFrontmatter(composed);
		expect(round.meta).toEqual(meta);
		expect(round.body.trim()).toBe(
			splitFrontmatter(`---\n---\n${BODY}`).body.trim(),
		);
	});

	it("round-trips newsletter subject + preview as typed strings", () => {
		const meta: DocumentMeta = {
			title: "Issue 12",
			subtitle: "",
			subject: "What I learned shipping every week",
			preview: "A short note on consistency over intensity.",
			lang: "en-GB",
		};
		const composed = composeFrontmatter(meta, BODY);
		expect(composed).toContain("subject:");
		expect(composed).toContain("preview:");
		expect(composed).toContain("lang:");

		const round = splitFrontmatter(composed);
		expect(typeof round.meta.subject).toBe("string");
		expect(typeof round.meta.preview).toBe("string");
		expect(round.meta.subject).toBe(meta.subject);
		expect(round.meta.preview).toBe(meta.preview);
		expect(round.meta.lang).toBe(meta.lang);
	});

	it("gives back every byte when no field changed", () => {
		const documents = [
			"---\ntitle: 'T'   # the working title\ndate: 2026-06-16\ntags: [a, b]\n---\n\n* one\n* two",
			"---\ntitle: T\n---\nNo blank line above.\n",
			"---\ntitle: T\n---",
			"---\r\ntitle: T\r\n---\r\n\r\nWindows line ends.\r\n",
			"\uFEFF---\ntitle: T\n---\n\nA byte order mark.\n",
			"---\n---\n\nAn empty block.\n",
			"---\n\nAn opening scene.\n\n---\n\nChapter two.\n",
			"---\ntitle: Draft: the second one\nnotes: call Sam\n---\n\nChapter two.\n",
			"---\n- a\n- b\n---\n\nA list, not a header.\n",
			"\n\n    code first\n",
			"---\ntitle: T\n---   ",
			"---\ntitle: T\n---\n\n    ",
			"    ",
			"",
		];
		for (const markdown of documents) {
			const { meta, body, frontmatter } = splitFrontmatter(markdown);
			expect(composeFrontmatter(meta, body, frontmatter)).toBe(markdown);
		}
	});

	it.each([
		["---\ntitle: T\n---   ", "---\ntitle: T\n---   \n\nHello\n"],
		["---\ntitle: T\n---", "---\ntitle: T\n---\n\nHello\n"],
		["---\r\ntitle: T\r\n---", "---\r\ntitle: T\r\n---\r\n\r\nHello\n"],
		["---\ntitle: T\n---\n\n    ", "---\ntitle: T\n---\n\nHello\n"],
		["\n    ", "\nHello\n"],
	])("takes the first typed words of %j as a paragraph", (markdown, typed) => {
		const { meta, frontmatter } = splitFrontmatter(markdown);
		expect(composeFrontmatter(meta, "Hello\n", frontmatter)).toBe(typed);
		if (!meta.title) return;
		expect(
			composeFrontmatter({ ...meta, title: "New" }, "Hello\n", frontmatter),
		).toBe(typed.replace("title: T", "title: New"));
	});

	it("starts a body of spaces on its own line", () => {
		expect(composeFrontmatter(EMPTY_META, "   ", "---\n---")).toBe(
			"---\n---\n\n   ",
		);
	});

	it.each([
		["a value that holds itself", "a: &a\n  self: *a\ntitle: Old\n"],
		["a list that holds itself", "title: Old\nsubject: &s\n  - *s\n"],
		[
			"a title with the keys of an object",
			"title: Old\npreview:\n  toString: 1\n",
		],
	])("edits a header with %s", (_, yaml) => {
		const { meta, body, frontmatter } = splitFrontmatter(
			`---\n${yaml}---\n\nBody.\n`,
		);
		expect(
			composeFrontmatter({ ...meta, title: "New" }, body, frontmatter),
		).toBe(`---\n${yaml.replace("Old", "New")}---\n\nBody.\n`);
	});

	it("keeps the old Mac line ends of a header", () => {
		const saved = "---\r# mine\rtitle: Old\r---\r\rBody.\r";
		const { meta, body, frontmatter } = splitFrontmatter(saved);
		expect(body).toBe("Body.\r");
		expect(composeFrontmatter(meta, body, frontmatter)).toBe(saved);
		expect(
			composeFrontmatter({ ...meta, title: "New" }, body, frontmatter),
		).toBe(saved.replace("Old", "New"));
	});

	it("shows a block that is not a YAML mapping as body text", () => {
		const scene = "---\n\nAn opening scene.\n\n---\n\nChapter two.\n";
		expect(splitFrontmatter(scene)).toEqual({
			meta: EMPTY_META,
			frontmatter: "",
			body: scene,
		});
		const titled = composeFrontmatter({ ...EMPTY_META, title: "Book" }, scene);
		expect(titled).toBe(`---\ntitle: Book\n---\n\n${scene}`);
	});

	it.each([
		"# Chapter one",
		"2026-01-15",
		"null",
		"~",
	])("shows %j between two rules as body text", (opening) => {
		const scene = `---\n\n${opening}\n\n---\n\nChapter two.\n`;
		expect(splitFrontmatter(scene)).toEqual({
			meta: EMPTY_META,
			frontmatter: "",
			body: scene,
		});
	});

	it("rewrites only the lines of the field that changed", () => {
		const head =
			"---\n# mine\ntags: [a, b]\ntitle: >\n  Old\n\n  title\nsubtitle: S # why\ndate: 2026-06-16\n---\n\n";
		const { meta, body, frontmatter } = splitFrontmatter(`${head}Body.\n`);
		expect(
			composeFrontmatter({ ...meta, title: "New: title" }, body, frontmatter),
		).toBe(
			"---\n# mine\ntags: [a, b]\ntitle: 'New: title'\nsubtitle: S # why\ndate: 2026-06-16\n---\n\nBody.\n",
		);
		expect(
			composeFrontmatter({ ...meta, subtitle: "" }, body, frontmatter),
		).toBe(`${head.replace("subtitle: S # why\n", "")}Body.\n`);
		expect(
			composeFrontmatter({ ...meta, subject: "Hi" }, body, frontmatter),
		).toBe(
			`${head.replace("2026-06-16\n", "2026-06-16\nsubject: Hi\n")}Body.\n`,
		);
	});

	it("keeps Windows line ends, comments and key order around a changed field", () => {
		const head =
			"---\r\n# mine\r\ntitle: Old\r\n  # why\r\ntags: [a, b]\r\n---\r\n\r\n";
		const { meta, body, frontmatter } = splitFrontmatter(`${head}Body.\r\n`);
		expect(
			composeFrontmatter(
				{ ...meta, title: "New", subject: "Hi" },
				body,
				frontmatter,
			),
		).toBe(
			`${head.replace("Old", "New").replace("b]\r\n", "b]\r\nsubject: Hi\r\n")}Body.\r\n`,
		);
		expect(composeFrontmatter({ ...EMPTY_META, title: "T" }, "Body.\r\n")).toBe(
			"---\r\ntitle: T\r\n---\r\n\r\nBody.\r\n",
		);
	});

	it.each([
		"|",
		"| # why",
	])("replaces a block value whole, with the lines that start with #: %s", (start) => {
		const { meta, body, frontmatter } = splitFrontmatter(
			`---\n# mine\ntitle: ${start}\n  Old\n  # part of it\n---\n\nBody.\n`,
		);
		expect(
			composeFrontmatter({ ...meta, title: "New" }, body, frontmatter),
		).toBe("---\n# mine\ntitle: New\n---\n\nBody.\n");
	});

	it.each([
		["title: &t |\n  line 1\n  # part of it\n", ""],
		["title: !!str >-\n  line 1\n\n  # part of it\n", ""],
		['title: "line 1\n  # inside quotes"\n', ""],
		["title: 'it''s\n  # inside quotes'\n", ""],
		["title: one\n  two\n", "  # a note\n"],
		["title: |\n  line 1\n", " # a note\n"],
		["title: |2\n   line 1\n", " # a note\n"],
		["title:\n- a\n- b\n", "# a note\n"],
		["title: # a note\n  one\n", ""],
	])("replaces all of a field and nothing after it: %j then %j", (field, after) => {
		const { meta, body, frontmatter } = splitFrontmatter(
			`---\n${field}${after}other: 1\n---\n\nBody.\n`,
		);
		expect(
			composeFrontmatter({ ...meta, title: "New" }, body, frontmatter),
		).toBe(`---\ntitle: New\n${after}other: 1\n---\n\nBody.\n`);
	});

	it("keeps every key when a block's layout can't be edited by line", () => {
		const { meta, body, frontmatter } = splitFrontmatter(
			"---\n{ title: Old, tags: [a, b] }\n---\n\nBody.\n",
		);
		const next = composeFrontmatter(
			{ ...meta, title: "New" },
			body,
			frontmatter,
		);
		expect(splitFrontmatter(next).meta.title).toBe("New");
		expect(next).toMatch(/tags:\n\s+- a\n\s+- b\n/);
	});

	it("removes the block with its last field", () => {
		const { meta, body, frontmatter } = splitFrontmatter(
			"---\ntitle: T\n---\n\nBody.\n",
		);
		expect(composeFrontmatter({ ...meta, title: "" }, body, frontmatter)).toBe(
			"Body.\n",
		);
	});

	it("compose is idempotent (compose∘split∘compose == compose)", () => {
		const meta: DocumentMeta = {
			title: "Stable",
			subtitle: "Idempotent",
			subject: "A subject line",
			preview: "A preview snippet",
			lang: "en-GB",
		};
		const once = composeFrontmatter(meta, BODY);
		const split = splitFrontmatter(once);
		const twice = composeFrontmatter(split.meta, split.body, split.frontmatter);
		expect(twice).toBe(once);
	});

	it("handles title-only and subtitle-only documents", () => {
		const titleOnly = composeFrontmatter(
			{
				title: "Just a title",
				subtitle: "",
				subject: "",
				preview: "",
				lang: "",
			},
			BODY,
		);
		expect(splitFrontmatter(titleOnly).meta).toEqual({
			title: "Just a title",
			subtitle: "",
			subject: "",
			preview: "",
			lang: "",
		});

		const subtitleOnly = composeFrontmatter(
			{
				title: "",
				subtitle: "Just a subtitle",
				subject: "",
				preview: "",
				lang: "",
			},
			BODY,
		);
		expect(splitFrontmatter(subtitleOnly).meta).toEqual({
			title: "",
			subtitle: "Just a subtitle",
			subject: "",
			preview: "",
			lang: "",
		});
	});
});

describe("which opening --- block is a header", () => {
	it.each(fixture.cases)("reads $name", (expected) => {
		const { markdown, isHeader, words, title } = expected;
		const { meta, body, frontmatter } = splitFrontmatter(markdown);
		expect(frontmatter.trim() !== "").toBe(isHeader);
		expect(frontmatter + body).toBe(markdown);
		expect(composeFrontmatter(meta, body, frontmatter)).toBe(markdown);
		expect(countWords(markdown)).toBe(words);
		expect(deriveTitleFromMarkdown(markdown)).toBe(title);
	});

	it.each(
		fixture.cases.filter(({ isHeader }) => !isHeader),
	)("puts a title above $name and takes it away again", ({
		markdown,
		words,
	}) => {
		const text = markdown.replace("\uFEFF", "");
		const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
		const { meta, body, frontmatter } = splitFrontmatter(markdown);
		const titled = composeFrontmatter(
			{ ...meta, title: "Book" },
			body,
			frontmatter,
		);
		expect(titled).toBe(["---", "title: Book", "---", "", text].join(eol));
		expect(countWords(titled)).toBe(words);
		const again = splitFrontmatter(titled);
		expect(again.meta.title).toBe("Book");
		expect(again.body).toBe(text);
		expect(composeFrontmatter(EMPTY_META, again.body, again.frontmatter)).toBe(
			text,
		);
	});

	it.each([
		"\n",
		"\r\n",
	])("keeps a block below blank lines on show when a title comes and goes (%j)", (eol) => {
		const markdown = ["", "", "---", "Note: buy milk", "---", "", "Body."].join(
			eol,
		);
		const set = (text: string, title: string) => {
			const { body, frontmatter } = splitFrontmatter(text);
			return composeFrontmatter({ ...EMPTY_META, title }, body, frontmatter);
		};
		const cleared = set(set(markdown, "Book"), "");
		expect(cleared).toBe(markdown.replace(eol, ""));
		expect(countWords(cleared)).toBe(countWords(markdown));
	});

	it("keeps the other keys a header when its title goes", () => {
		const { meta, body, frontmatter } = splitFrontmatter(
			"---\n\ntitle: T\nlayout: post\n---\n\nBody.\n",
		);
		expect(composeFrontmatter({ ...meta, title: "" }, body, frontmatter)).toBe(
			"---\nlayout: post\n---\n\nBody.\n",
		);
	});
});
