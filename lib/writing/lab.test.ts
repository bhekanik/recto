import { describe, expect, it } from "vitest";
import { parseMarkdown } from "@/lib/markdown/parse";
import {
	cutRanges,
	cutting,
	decideWalkingCut,
	fittingCuts,
	followReview,
	type LabReview,
	labMarksFor,
	passageScope,
	proposalFor,
	proposalWords,
	toggleCut,
	toggleCutAt,
	trimLabel,
	walkThrough,
	withoutRanges,
} from "./lab";
import { emptyWritingState, type WritingState } from "./state";

const base = "So, basically, the plan works. It really does work well.";
const at = (text: string) => ({
	from: base.indexOf(text),
	to: base.indexOf(text) + text.length,
});
const cut = (text: string, reason = "filler") => ({ ...at(text), reason });

function proposal() {
	const made = proposalFor(
		10,
		base,
		[cut("basically, "), cut("So, "), cut(" really")],
		1,
	);
	if (!made) throw new Error("no proposal");
	return made;
}

describe("the Lab's trim proposal", () => {
	it("orders cuts, drops ones that do not fit or overlap, and names the preset", () => {
		expect(
			fittingCuts(
				[
					{ from: 10, to: 20, reason: "" },
					{ from: 0, to: 4, reason: "" },
					{ from: 15, to: 25, reason: "" },
					{ from: 12, to: 14, reason: "" },
					{ from: 50, to: 99, reason: "" },
					{ from: 30, to: 30, reason: "" },
				],
				60,
			).map((c) => [c.from, c.to]),
		).toEqual([
			[0, 4],
			[10, 20],
		]);
		expect(proposalFor(20, base, [], 0)).toBeNull();
		expect(trimLabel(10)).toBe("Shorten by a tenth");
		expect(trimLabel(50)).toBe("Shorten by half");
	});

	it("counts words before and after the cuts still crossed out", () => {
		const p = proposal();
		expect(proposalWords(p)).toEqual({ before: 10, after: 7, percent: 30 });
		const kept = toggleCut(p, 0);
		expect(cutRanges(kept)).toEqual([at("basically, "), at(" really")]);
		expect(proposalWords(kept)).toEqual({ before: 10, after: 8, percent: 20 });
	});

	it("toggles the cut under a click, and only that one", () => {
		const p = proposal();
		const kept = toggleCutAt(p, base.indexOf("really") + 2);
		expect(kept.kept).toEqual([2]);
		expect(toggleCutAt(kept, base.indexOf("really")).kept).toEqual([]);
		expect(toggleCutAt(p, base.indexOf("plan"))).toBe(p);
	});

	it("walks through cuts in order, keeping or cutting each", () => {
		let p = walkThrough(toggleCut(proposal(), 0));
		expect(p.walking).toBe(1);
		p = decideWalkingCut(p, true);
		expect(p).toMatchObject({ walking: 2, kept: [0, 1] });
		p = decideWalkingCut(p, false);
		expect(p).toMatchObject({ walking: null, kept: [0, 1] });
		// With everything kept, the walkthrough starts at the first cut.
		const all = [0, 1, 2].reduce(toggleCut, proposal());
		expect(walkThrough(all).walking).toBe(0);
		expect(decideWalkingCut(all, true)).toBe(all);
	});

	it("deletes the cuts and carries alternatives and ghosts past them", () => {
		const text = "Keep this. Cut me. Keep that word.";
		const state: WritingState = {
			...emptyWritingState(),
			ghosts: [{ id: "g", location: text.indexOf("this"), length: 4 }],
			alternatives: [
				{
					id: "a",
					scope: "word",
					location: text.indexOf("word"),
					length: 4,
					candidates: [
						{ id: "o", text: "word", author: "human" },
						{ id: "x", text: "term", author: "ai" },
					],
					activeId: "o",
					detached: false,
				},
			],
		};
		const result = cutting(state, text, [
			{ from: text.indexOf(" Cut me."), to: text.indexOf(" Keep that") },
		]);
		expect(result?.markdown).toBe("Keep this. Keep that word.");
		expect(result?.state.ghosts).toEqual([{ id: "g", location: 5, length: 4 }]);
		expect(result?.state.alternatives[0]).toMatchObject({
			location: "Keep this. Keep that ".length,
			length: 4,
			detached: false,
		});
		expect(withoutRanges(base, [at("So, "), at(" really")])).toBe(
			"basically, the plan works. It does work well.",
		);
	});

	it("closes the marks that several cuts leave open", () => {
		const base =
			"One **two three** four five.\n\nSee [the old site](https://x.y/a) right now and _then_ go.\n";
		const at = (words: string) => ({
			from: base.indexOf(words),
			to: base.indexOf(words) + words.length,
		});
		expect(
			cutting(emptyWritingState(), base, [
				at(" three** four"),
				at("old "),
				at(" and _then_"),
			])?.markdown,
		).toBe(
			"One **two** five.\n\nSee [the site](https://x.y/a) right now go.\n",
		);
	});

	it.each([
		[
			"touch",
			"One **two** **three four** five.\n",
			["**two**", " **three "],
			"One **four** five.\n",
		],
		[
			"have only the end of a mark between them",
			"One _**two**_ _**three four**_ five.\n",
			["**two**", " _**three "],
			"One _**four**_ five.\n",
		],
		[
			"cross blocks",
			"One **two x three**\n\nMid.\n\nEnd **four five six seven**.\n\nTail.\n",
			["One **two", " three**\n\nMid.\n\nEnd **four "],
			" **xfive six seven**.\n\nTail.\n",
		],
	])("keeps the words around cuts that %s", (_, base, words, expected) => {
		const cuts = words.map((cut) => ({
			from: base.indexOf(cut),
			to: base.indexOf(cut) + cut.length,
		}));
		expect(cutting(emptyWritingState(), base, cuts)?.markdown).toBe(expected);
	});

	it.each([
		["10. zero\n\n9. nine\n\n       **code**\n", "9. nine\n\n"],
		["1. first\n\n       code\n\n2. second\n", "1. "],
		["10. zero\n\n- one\n\n      **code**\n", "- one\n\n"],
		["Zero.\n\n- one\n\n      code\n\n- two\n", "- one\n\n"],
		["One.\n\n## Two\nThree.\n", "\n## Two\n"],
		["- [x] done\n\n- two\n\n  body\n", "- two\n\n"],
	])("refuses a cut in %j that changes a block it does not touch", (base, cut) => {
		const from = base.indexOf(cut);
		const range = { from, to: from + cut.length };
		expect(cutting(emptyWritingState(), base, [range])).toBeNull();
	});

	it.each([
		["Keep **bold** and tail.\n", ["Keep **bo", " and tail.\n"], "**ld**"],
		[
			"- one\r\n- **two** three\r\n- four\r\n",
			["**t", " three\r\n- four\r\n"],
			"- one\r\n- **wo**",
		],
	])("keeps the words before a cut to the end of %j", (base, words, expected) => {
		const cuts = words.map((cut) => ({
			from: base.indexOf(cut),
			to: base.indexOf(cut) + cut.length,
		}));
		expect(cutting(emptyWritingState(), base, cuts)?.markdown).toBe(expected);
	});

	it.each([
		["paragraphs", "This is", "\n\n"],
		["one list", "- This is", "\n"],
	])("makes a hundred cuts in %s without a full read for each", (_, start, end) => {
		const line = `${start} a **typical paragraph** with _italic phrases_ in it.`;
		const draft = `${line}${end}`.repeat(800);
		const cuts = [...draft.matchAll(/typical/g)]
			.filter((_, index) => index % 8 === 0)
			.map(({ index }) => ({ from: index, to: index + "typical".length }));
		const timeOf = (work: () => void) => {
			const start = performance.now();
			work();
			return performance.now() - start;
		};
		const read = timeOf(() => parseMarkdown(draft));
		let cut: ReturnType<typeof cutting> = null;
		const cutTime = timeOf(() => {
			cut = cutting(emptyWritingState(), draft, cuts);
		});
		expect(cut).toMatchObject({
			markdown: draft
				.replace(/typical/g, (word, at) =>
					cuts.some(({ from }) => from === at) ? "" : word,
				)
				.replaceAll("** paragraph**", " **paragraph**"),
		});
		expect(cutTime).toBeLessThan(10 * read);
	});

	it("refuses cuts that overlap or run past the text", () => {
		const state = emptyWritingState();
		expect(
			cutting(state, "abcdef", [
				{ from: 0, to: 3 },
				{ from: 2, to: 4 },
			]),
		).toBeNull();
		expect(cutting(state, "abc", [{ from: 1, to: 9 }])).toBeNull();
		expect(cutting(state, "abc", [])).toBeNull();
	});
});

describe("the Lab's review", () => {
	const text = "One clear line. A muddled bit here. The end.";
	const review: LabReview = {
		pass: "clarity",
		assessment: "Mostly clear.",
		findings: [
			{
				from: text.indexOf("A muddled"),
				to: text.indexOf(" The end"),
				reason: "unclear",
				suggestion: "A clearer bit.",
			},
			{ from: text.indexOf("end"), to: text.indexOf("end") + 3, reason: "x" },
		],
		opening: { from: 0, to: text.length },
		openings: [],
		dropped: 0,
		text,
	};

	it("moves findings with an edit before them and stretches one edited inside", () => {
		const typed = `Intro. ${text}`;
		const moved = followReview(review, typed);
		expect(moved.findings.map((f) => typed.slice(f.from, f.to))).toEqual([
			"A muddled bit here.",
			"end",
		]);
		const inside = text.replace("muddled", "very muddled");
		expect(
			followReview(review, inside).findings.map((f) =>
				inside.slice(f.from, f.to),
			),
		).toEqual(["A very muddled bit here.", "end"]);
		expect(followReview(review, text)).toBe(review);
	});

	it("drops a finding an edit cuts across", () => {
		const across = text.replace("here. The", "here! Then the");
		const followed = followReview(review, across);
		expect(followed.findings.map((f) => f.reason)).toEqual(["x"]);
		expect(followed.text).toBe(across);
	});

	it("follows what is unchanged between two edits made at once", () => {
		const before = "A [link] here. A calm sea waits.\n\n[link]: https://a.b";
		const after = "A [link](https://a.b) here. A calm sea waits.";
		const from = before.indexOf("calm sea");
		const followed = followReview(
			{
				...review,
				text: before,
				findings: [{ from, to: from + 8, reason: "x" }],
			},
			after,
		);
		expect(followed.findings.map((f) => after.slice(f.from, f.to))).toEqual([
			"calm sea",
		]);
	});

	it.each<[where: string, after: string, kept?: string[]]>([
		[
			"a link address",
			"He built the [column](https://a.b/pillar). An anchor waits.",
		],
		[
			"other words around it",
			"She bought a marble pillar at the shop. An anchor waits.",
		],
		["a longer word", "He built the pillar-free column. An anchor waits."],
		[
			"another paragraph",
			"He built it. An anchor waits.\n\nShe saw the pillar.",
			[],
		],
	])("does not move a deleted finding into %s", (_what, after, kept = [
		"anchor",
	]) => {
		const before = "He built a pillar. An anchor waits.";
		const found = (words: string) => ({
			from: before.indexOf(words),
			to: before.indexOf(words) + words.length,
			reason: words,
		});
		const followed = followReview(
			{ ...review, text: before, findings: [found("pillar"), found("anchor")] },
			after,
		);
		expect(
			followed.findings.map((f) => [f.reason, after.slice(f.from, f.to)]),
		).toEqual(kept.map((words) => [words, words]));
	});

	it.each([
		"",
		"\n\nThe end.",
	])("drops the finding of a removed paragraph when the next one changes too%j", (rest) => {
		const before = `He saw a pillar in the hall.\n\nShe saw a pillar in the yard.${rest}`;
		const from = before.indexOf("pillar");
		const findings = [{ from, to: from + 6, reason: "" }];
		expect(
			followReview(
				{ ...review, text: before, findings },
				`She saw a pillar in the garden.${rest}`,
			).findings,
		).toEqual([]);
	});

	it.each([
		[
			"keeps",
			"is",
			"A big pillar<!--flag: x--> or wall<!--flag: x--> is.",
			true,
		],
		["drops", "is not", "A big pillar or wall<!--flag: x--> is.", false],
	])("%s a flag when the words change and the number of equal flags %s the same", (_what, _is, after, isKept) => {
		const token = "<!--flag: x-->";
		const before = `A pillar${token} or wall${token} was.`;
		const from = before.lastIndexOf(token);
		const walk = {
			at: 0,
			decided: {},
			flags: { 0: { from, to: from + token.length } },
		};
		const followed = followReview(
			{ ...review, text: before, findings: [], walk },
			after,
		);
		const at = after.lastIndexOf(token);
		expect(followed.walk?.flags).toEqual(
			isKept ? { 0: { from: at, to: at + token.length } } : {},
		);
	});

	it("keeps a paragraph between two changed ones with Windows line ends", () => {
		const textOf = (word: string, last: string) =>
			`${`${word} `.repeat(250)}ends.\r\n\r\nA calm sea.\r\n \r\nAn ${last} anchor waits.`;
		const before = textOf("old", "old");
		const after = textOf("newer", "odd");
		const from = before.indexOf("calm sea");
		const { findings } = followReview(
			{
				...review,
				text: before,
				findings: [{ from, to: from + 8, reason: "" }],
			},
			after,
		);
		expect(findings.map((f) => after.slice(f.from, f.to))).toEqual([
			"calm sea",
		]);
	});

	it("follows findings between corrections in many paragraphs", () => {
		const before = Array.from(
			{ length: 40 },
			(_, i) => `Teh pillar ${i} stands.`,
		).join("\n\n");
		const after = before.replaceAll("Teh", "The");
		const findings = [...before.matchAll(/pillar \d+/g)].map((match) => ({
			from: match.index,
			to: match.index + match[0].length,
			reason: match[0],
		}));
		const followed = followReview({ ...review, text: before, findings }, after);
		expect(followed.findings.map((f) => after.slice(f.from, f.to))).toEqual(
			findings.map(({ reason }) => reason),
		);
	});

	it("draws findings and cuts as marks, cuts carrying their index", () => {
		const marks = labMarksFor(proposal(), null);
		expect(marks.map((m) => [m.kind, m.text, m.index])).toEqual([
			["lab-cut", "So, ", 0],
			["lab-cut", "basically, ", 1],
			["lab-cut", " really", 2],
		]);
		expect(
			labMarksFor(toggleCut(proposal(), 2), null).map((m) => m.kind),
		).toEqual(["lab-cut", "lab-cut", "lab-kept"]);
		expect(labMarksFor(null, review).map((m) => [m.kind, m.text])).toEqual([
			["lab-finding", "A muddled bit here."],
			["lab-finding", "end"],
		]);
	});

	it("compares a passage at the scope its text has", () => {
		expect(passageScope("muddled")).toBe("word");
		expect(passageScope("A muddled bit.")).toBe("sentence");
		expect(passageScope("One.\nTwo.")).toBe("paragraph");
	});
});
