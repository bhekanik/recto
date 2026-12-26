import { describe, expect, it } from "vitest";

import { combineIssues, runStyle, toResult } from "./check";
import { SIMPLER } from "./simpler-wording";
import type { CheckOptions, FoundIssue } from "./types";

const OPTIONS: CheckOptions = {
	correctness: true,
	style: { passive: true, readability: true, adverb: true, weasel: true },
	variety: "british",
	audience: "general",
	dictionary: [],
	checksOff: [],
};

const HARD =
	"The organisational restructuring programme, notwithstanding considerable internal opposition from departmental representatives, subsequently necessitated comprehensive reconsideration of established administrative responsibilities.";

async function style(markdown: string, options: Partial<CheckOptions> = {}) {
	const all = { ...OPTIONS, ...options };
	const found = await runStyle(markdown, all);
	return toResult(markdown, all, found, { state: "ready", issues: [] });
}

function apply(
	markdown: string,
	fix: { from: number; to: number; text: string },
) {
	return markdown.slice(0, fix.from) + fix.text + markdown.slice(fix.to);
}

describe("style checks", () => {
	it("offers a simpler phrase and keeps its capital letter", async () => {
		const text = "In order to win, we utilise the plan.";
		const { issues } = await style(text);
		const fixes = issues.map((issue) => issue.fixes[0]);
		expect(issues.map((issue) => issue.text)).toEqual([
			"In order to",
			"utilise",
		]);
		expect(fixes[0] && apply(text, fixes[0])).toBe(
			"To win, we utilise the plan.",
		);
		expect(fixes[1] && apply(text, fixes[1])).toBe(
			"In order to win, we use the plan.",
		);
	});

	it("removes an adverb together with its space", async () => {
		const text = "She quickly ran home.";
		const { issues } = await style(text);
		const fix = issues[0]?.fixes[0];
		expect(issues[0]).toMatchObject({ category: "adverb", text: "quickly" });
		expect(fix && apply(text, fix)).toBe("She ran home.");
	});

	it("never offers a wording that it would mark again", async () => {
		const wordings = Object.values(SIMPLER).flat();
		const marked = await Promise.all(
			wordings.map(async (wording) => {
				const { issues } = await style(`They ${wording} here.`);
				return issues.some(({ text }) => text === wording) ? [wording] : [];
			}),
		);
		expect(new Set(marked.flat())).toEqual(new Set());
	});

	it("offers a wording only where it fits the article", async () => {
		const { issues } = await style("An additional test, an equitable deal.");
		expect(issues.map(({ fixes }) => fixes.map(({ text }) => text))).toEqual([
			["extra"],
			[],
		]);
	});

	it("does not call “things” an adverb", async () => {
		const { issues } = await style("These things exist in various forms.");
		expect(
			issues.map(({ category, fixes }) => [category, fixes.length]),
		).toEqual([
			["weasel", 0],
			["weasel", 1],
		]);
	});

	it("does not offer to remove a word where the sentence would break", async () => {
		const { issues } = await style("It was a very old house, not really mine.");
		for (const issue of issues) expect(issue.fixes).toEqual([]);
		expect(issues.map((issue) => issue.text)).toContain("very");
	});

	it.each([
		"You can like someone without being particularly interested in them.",
		"You no longer particularly enjoy it.",
		"He doesn’t really know.",
		"She felt lonely.",
	])("leaves the word that carries the meaning in %j", async (text) => {
		expect((await style(text)).issues).toEqual([]);
	});

	it("gives a reason and an example that fit the word", async () => {
		const { issues } = await style(
			"It has various forms. She really ran. She left quietly. It was opened.",
		);
		expect(issues.map(({ text, message }) => [text, message])).toEqual([
			["various", expect.stringContaining("more than one")],
			["really", expect.stringContaining("emphasis")],
			["quietly", expect.stringContaining("One exact word")],
			["was opened", expect.stringContaining("who did it")],
		]);
		expect(new Set(issues.map(({ example }) => example?.after)).size).toBe(4);
	});

	it("does not object to “it was” or “there are”", async () => {
		const { issues } = await style(
			"It was late. There are two doors here. The dog slept.",
		);
		expect(issues).toEqual([]);
	});

	it("marks the whole passive verb", async () => {
		const { issues } = await style("The lamp was taken by him.");
		expect(
			issues
				.filter((issue) => issue.category === "passive")
				.map((issue) => [issue.text, issue.message.split(" is in ")[0]]),
		).toEqual([["was taken", "“was taken”"]]);
	});

	it("knows a regular verb in the passive from an adjective or a name", async () => {
		const { issues } = await style(
			"The gate was opened at noon. She was tired. The wall is red. He is Mohammed. It was\n\nplanted here.",
		);
		expect(issues.map((issue) => issue.text)).toEqual(["was opened"]);
	});

	it("ignores code and link targets", async () => {
		const { issues } = await style(
			"Run `utilise really` or read [this](https://a.b/in-order-to-utilise).\n\n```\nutilise\n```",
		);
		expect(issues).toEqual([]);
	});

	it("does not ask the writer to cut a word that carries the meaning", async () => {
		const { issues } = await style("Love is there if only we care to look.");
		expect(issues).toEqual([]);
	});

	it("leaves out a category the writer turned off", async () => {
		const { issues } = await style("She quickly ran home.", {
			style: { passive: true, readability: true, adverb: false, weasel: true },
		});
		expect(issues).toEqual([]);
	});
});

describe("readability", () => {
	it("marks a dense sentence and leaves a plain one alone", async () => {
		const { issues, stats } = await style(`We went home. ${HARD}`);
		const sentences = issues.filter(
			(issue) => issue.category === "readability",
		);
		expect(sentences.map((issue) => issue.text)).toEqual([HARD]);
		expect(sentences[0]?.severe).toBe(true);
		expect(stats).toMatchObject({ sentences: 2, paragraphs: 1, veryHard: 1 });
	});

	it("knows a dense sentence again after a small correction in it", async () => {
		const keyOf = async (text: string) =>
			(await style(text)).issues.find(
				(issue) => issue.category === "readability",
			)?.key;
		const slip = HARD.replace("The ", "Teh ");
		expect(await keyOf(slip)).toBe(await keyOf(HARD));
		expect(await keyOf(HARD)).not.toBe(
			await keyOf(HARD.replace("administrative responsibilities", "customs")),
		);
	});

	it("allows harder sentences for an expert audience", async () => {
		const text =
			"The committee reviewed every proposal from the regional offices before it published the final budget for next year.";
		const general = await style(text);
		const expert = await style(text, { audience: "expert" });
		expect(general.stats?.hard).toBe(1);
		expect(expert.stats?.hard).toBe(0);
	});

	it("has no grade for an empty draft", async () => {
		const { stats } = await style("");
		expect(stats).toMatchObject({ grade: null, words: 0 });
	});
});

describe("combineIssues", () => {
	const issue = (part: Partial<FoundIssue>): FoundIssue => ({
		from: 0,
		to: 4,
		rule: "SpellCheck",
		category: "spelling",
		message: "",
		fixes: [],
		...part,
	});

	it("keeps the correction when a style note covers the same words", () => {
		const combined = combineIssues(
			"realy good",
			[issue({ rule: "adverb", category: "adverb", to: 5 }), issue({ to: 5 })],
			OPTIONS,
		);
		expect(combined.map((found) => found.rule)).toEqual(["SpellCheck"]);
	});

	it("gives an issue the same key when text elsewhere changes", () => {
		const short = "one two thsi three four";
		const long = `A new opening line. ${short}`;
		const at = (text: string) =>
			combineIssues(
				text,
				[issue({ from: text.indexOf("thsi"), to: text.indexOf("thsi") + 4 })],
				OPTIONS,
			)[0]?.key;
		expect(at(short)).toBe(at(long));
		expect(at(short)).not.toBe(at("one two thsi five six"));
	});

	it("gives repeated issues different ids", () => {
		const text = "x x thsi y y\n\nx x thsi y y";
		const first = text.indexOf("thsi");
		const second = text.lastIndexOf("thsi");
		const ids = combineIssues(
			text,
			[
				issue({ from: first, to: first + 4 }),
				issue({ from: second, to: second + 4 }),
			],
			OPTIONS,
		).map((found) => found.id);
		expect(new Set(ids).size).toBe(2);
	});

	it("drops a fix that would delete a writing flag", () => {
		const text = "could <!--flag: check--> of";
		const [found] = combineIssues(
			text,
			[
				issue({
					to: text.length,
					fixes: [{ from: 0, to: text.length, text: "could have" }],
				}),
			],
			OPTIONS,
		);
		expect(found?.fixes).toEqual([]);
	});

	it("leaves out checks that are turned off", () => {
		expect(
			combineIssues("thsi", [issue({})], {
				...OPTIONS,
				checksOff: ["SpellCheck"],
			}),
		).toEqual([]);
	});
});
