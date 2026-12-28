// @vitest-environment node
import { slimBinaryInlined } from "harper.js/slimBinaryInlined";
import { beforeAll, describe, expect, it } from "vitest";

import {
	createProofreader,
	isTechnicalToken,
	type Proofreader,
} from "./harper";
import type { CheckOptions } from "./types";

const OPTIONS: CheckOptions = {
	correctness: true,
	style: null,
	variety: "british",
	audience: "general",
	dictionary: [],
	checksOff: [],
};

let proofreader: Proofreader;

beforeAll(async () => {
	proofreader = await createProofreader(slimBinaryInlined);
}, 60_000);

async function check(markdown: string, options: Partial<CheckOptions> = {}) {
	const { issues } = await proofreader.proofread(markdown, {
		...OPTIONS,
		...options,
	});
	return issues.map((issue) => ({
		...issue,
		text: markdown.slice(issue.from, issue.to),
	}));
}

async function firstFix(markdown: string) {
	const [issue] = await check(markdown);
	const fix = issue?.fixes[0];
	return fix
		? markdown.slice(0, fix.from) + fix.text + markdown.slice(fix.to)
		: null;
}

describe("spelling and grammar", () => {
	it.each([
		["Yesterday I recieved a letter.", "Yesterday I received a letter."],
		["We could of gone home.", "We could have gone home."],
		["They is here.", "They are here."],
		["This is a test,with no space.", "This is a test, with no space."],
		["I saw the the cat.", "I saw the cat."],
		["😀 Teh cat sat.", "😀 The cat sat."],
	])("corrects %j", async (wrong, right) => {
		expect(await firstFix(wrong)).toBe(right);
	});

	it("sorts what it finds into spelling, grammar and punctuation", async () => {
		const found = await check(
			"I recieved it. They is here. This is it,with luck.",
		);
		expect(found.map((issue) => issue.category).toSorted()).toEqual([
			"grammar",
			"punctuation",
			"spelling",
		]);
	});

	it.each([
		"A well-known shop shut.",
		"Our state-of-the-art kit came.",
		"---\ntitle: x\n---\n\nMy mother-in-law came.",
	])("finds a repeated word in a draft that opens %j", async (opening) => {
		const found = await check(
			`${opening}\n\nThe the shop is open. When it shut, the the owner left.`,
		);
		expect(found.map((issue) => issue.text)).toEqual(["The the", "the the"]);
	});

	it("names the article the writer needs", async () => {
		const [issue] = await check("She ate a apple.");
		expect(issue).toMatchObject({
			text: "a",
			message: "Use “an” before the next word.",
		});
	});

	it("follows the English variety", async () => {
		const text = "The colour of the sky.";
		expect(await check(text)).toEqual([]);
		expect(
			(await check(text, { variety: "american" })).map((issue) => issue.text),
		).toEqual(["colour"]);
		expect(await check(text)).toEqual([]);
	});

	it("lets frontmatter lang override the default English variety", async () => {
		const britishPiece = "---\nlang: en-GB\n---\n\nThe colour of the sky.";
		expect(await check(britishPiece, { variety: "american" })).toEqual([]);
		const americanPiece = "---\nlang: en-US\n---\n\nThe colour of the sky.";
		expect(
			(await check(americanPiece, { variety: "british" })).map(
				(issue) => issue.text,
			),
		).toEqual(["colour"]);
		const frenchPiece =
			"---\ntitle: Notes\nlang: fr\n---\n\nBonjour tout le monde, comment allez-vous.\n";
		expect(
			await proofreader.proofread(frenchPiece, {
				...OPTIONS,
				variety: "american",
			}),
		).toEqual({ state: "not-english", issues: [] });
		expect(
			await proofreader.proofread(
				"Bonjour tout le monde, comment allez-vous.\n",
				{
					...OPTIONS,
					variety: "american",
					isOtherLanguage: true,
				},
			),
		).toEqual({ state: "not-english", issues: [] });
	});

	it("knows dictionary words in any case, and their possessives", async () => {
		const text = "We met Zorbly today. That is zorbly's hat.";
		expect((await check(text)).length).toBeGreaterThan(0);
		expect(await check(text, { dictionary: ["Zorbly"] })).toEqual([]);
	});

	it("ignores frontmatter, code, links and technical names", async () => {
		expect(
			await check(
				[
					"---",
					"titel: thsi one",
					"---",
					"",
					"Open x.vercel.app in Next.js with `teh flag` and CodeMirror.",
					"",
					"Read [the page](https://a.b/teh/thsi).",
				].join("\n"),
			),
		).toEqual([]);
	});

	it("stops reporting a check that was turned off", async () => {
		const text = "I recieved it.";
		const [issue] = await check(text);
		expect(await check(text, { checksOff: [issue?.rule ?? ""] })).toEqual([]);
	});

	it("does not cover a French draft with spelling errors", async () => {
		const result = await proofreader.proofread(
			"Le chat dort sur la table pendant que les enfants mangent leur petit déjeuner avec beaucoup de confiture et regardent tranquillement tomber la neige dehors.",
			OPTIONS,
		);
		expect(result).toEqual({ state: "not-english", issues: [] });
	});

	it.each([
		["CodeMirror", "CodeMirror", true],
		["v2", "v2", true],
		["Open x.vercel.app now", "vercel", true],
		["Run Next.js today", "Next.", true],
		["Ping @alice today", "alice", true],
		["Check #release now", "release", true],
		["See foo_bar here", "bar", true],
		["Read a/b\\c now", "b", true],
		["The quuxblarg\u00a0foo.bar", "quuxblarg", false],
		["The quuxblarg wrote prose", "quuxblarg", false],
	])("classifies technical tokens accurately for %j (%j)", (markdown, token, expected) => {
		const from = markdown.indexOf(token);
		expect(isTechnicalToken(markdown, from, from + token.length)).toBe(
			expected,
		);
	});
});
