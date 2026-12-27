import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import {
	locateCuts,
	openingRange,
	parseAlternatives,
	parseCuts,
	parseMetaphors,
	parseReview,
	parseRewrites,
	readAll,
} from "./lab";

const draft =
	"Much of the struggle comes from trying to balance the obvious. It all depends, but it matters. The core should be obvious.";

describe("Lab trim cuts", () => {
	it("places a cut only where its text, or its words before plus its text, occurs once", () => {
		const { cuts, dropped } = locateCuts(draft, [
			{ text: "It all depends, but it matters. ", reason: "hedge" },
			// "obvious" occurs twice; the words before it pick the second.
			{ text: "obvious", before: "The core should be", reason: "repeats" },
			{ text: "obvious", reason: "ambiguous without context" },
			{ text: "not in the draft", reason: "invented" },
		]);
		expect(cuts.map((cut) => draft.slice(cut.from, cut.to))).toEqual([
			"It all depends, but it matters. ",
			"obvious",
		]);
		expect(cuts[1]?.from).toBe(draft.lastIndexOf("obvious"));
		expect(dropped).toBe(2);
	});

	it("drops overlapping cuts and cuts inside frontmatter", () => {
		const source = "---\ntitle: Draft\n---\nOne two three four.";
		const { cuts, dropped } = locateCuts(source, [
			{ text: "Draft", reason: "frontmatter" },
			{ text: "two three", reason: "a" },
			{ text: "three four", reason: "overlaps" },
		]);
		expect(cuts.map((cut) => source.slice(cut.from, cut.to))).toEqual([
			"two three",
		]);
		expect(dropped).toBe(2);
	});

	it("cuts in an opening passage between two rules", () => {
		const source = "---\n\nNote: buy milk now.\n\n---\n\nOne two.";
		const { cuts } = locateCuts(source, [{ text: " now", reason: "a" }]);
		expect(cuts).toHaveLength(1);
		const opening = openingRange(source);
		expect(opening && source.slice(opening.from, opening.to)).toBe(
			"Note: buy milk now.",
		);
	});

	it.each([
		["a byte order mark", "\uFEFF---\n\nNote: buy milk\n\n---\n\nBody.\n"],
		[
			"Windows line ends",
			"---\r\n\r\nNote: buy milk\r\n\r\n---\r\n\r\nBody.\r\n",
		],
	])("finds the opening of a draft with %s", (_, source) => {
		const opening = openingRange(source);
		expect(opening && source.slice(opening.from, opening.to)).toBe(
			"Note: buy milk",
		);
	});

	it("reads the JSON object out of a reply, fenced or not", () => {
		expect(
			parseCuts('```json\n{"cuts":[{"text":"a","reason":"b"}]}\n```'),
		).toEqual([{ text: "a", reason: "b" }]);
		expect(() => parseCuts("no json here")).toThrow();
		expect(() => parseCuts('{"other":1}')).toThrow();
	});
});

describe("Lab alternatives", () => {
	it("keeps distinct wordings of the right size, never the passage itself", () => {
		const reply =
			'{"alternatives":["pressure"," pressure ","tension","a much\\nlonger thing","struggle","friction","difficulty","challenge","strain"]}';
		expect(parseAlternatives(reply, "tension", "word")).toEqual({
			alternatives: [
				"pressure",
				"struggle",
				"friction",
				"difficulty",
				"challenge",
			],
		});
		expect(() => parseAlternatives("nothing", "tension", "word")).toThrow();
	});
});

describe("rewrites", () => {
	it("keeps three on one line, never the passage, with the draft's apostrophe", () => {
		const reply = JSON.stringify({
			alternatives: ["It’s so.", "It isn't.", "One.\nTwo.", "Three.", "Four."],
		});
		expect(parseRewrites(reply, "It’s so.", "It’s so. More.", 0)).toEqual({
			rewrites: ["It isn’t.", "One. Two.", "Three."],
		});
		expect(
			parseRewrites(reply, "Other.", "Other. It's so.", 0).rewrites[0],
		).toBe("It isn't.");
	});

	const offered = (source: string, text: string, passage = PASSAGE) =>
		parseRewrites(
			JSON.stringify({ alternatives: [text] }),
			passage,
			source,
			source.indexOf(passage),
		).rewrites;
	const PASSAGE = "It has various forms.";

	it.each([
		[
			"the next sentence",
			"It has various forms. It never explains why (yet). More.",
			"It has forms. It never explains why (yet).",
		],
		[
			"two next sentences",
			"It has various forms. It never explains why. More here.",
			"It has forms. It never explains why. More here.",
		],
		[
			"a short next sentence",
			"It has various forms. It did.",
			"It has forms. It did.",
		],
		[
			"the last sentence, in bold that runs on",
			"**We looked at it. It has various forms. It never explains** why.",
			"**We looked at it. It has forms.",
		],
		[
			"a sentence in straight quotes",
			"It doesn’t work well. It has various forms. It won’t help you.",
			"It has forms. It won't help you.",
		],
		[
			"a sentence that ends in a mark",
			"**We looked at it.** It has various forms.",
			"**We looked at it.** It has forms.",
		],
		[
			"a sentence that ends in a quote",
			"“We looked at it.” It has various forms.",
			'"We looked at it." It has forms.',
		],
		[
			"a sentence in brackets",
			"(We looked at it.) It has various forms.",
			"(We looked at it.) It has forms.",
		],
		[
			"a sentence with a footnote",
			"We looked at it.[^1] It has various forms.",
			"We looked at it.[^1] It has forms.",
		],
		[
			"the first sentence of its list item",
			"- We looked at it. It has various forms.",
			"We looked at it. It has forms.",
		],
		[
			"the list item before",
			"- We looked at it.\n- It has various forms.",
			"We looked at it. It has forms.",
		],
		[
			"the list item after",
			"- It has various forms.\n- We looked at it.",
			"It has forms. We looked at it.",
		],
		[
			"the item after in a loose list",
			"1. It has various forms.\n\n2. We looked at it.",
			"It has forms. We looked at it.",
		],
		[
			"the table cell beside it",
			"| A | B |\n| - | - |\n| It has various forms. | We looked at it. |",
			"It has forms. We looked at it.",
		],
		[
			"both sentences around it",
			"First sentence here. It has various forms. Last sentence here.",
			"First sentence here. [^1] Last sentence here.",
		],
	])("drops an answer that repeats %s", (_what, source, text) => {
		expect(offered(source, text)).toEqual([]);
	});

	it.each([
		[
			"There are various companies here. We hired Acme Inc. to build the app.",
			"One firm stands out. We hired Acme Inc.",
		],
		[
			"There are various times. Meet at 9 a.m. or later.",
			"There are times. Meet at 9 a.m.",
		],
		[
			"There are various places. Sales grew in the U.S. last year.",
			"There are places. Sales grew in the U.S.",
		],
		[
			"There are various ways. Wait and see... nobody knew.",
			"There are ways. Wait and see.",
		],
		[
			"There are various things I want to say. I want to help.",
			"Specifically, I want to help.",
		],
		[
			"This has various problems. Talk to Dr. Jones right now.",
			"It fails. Talk to Dr. Smith instead.",
		],
		["Check various items\nCheck the list, then ship.", "Check the list"],
	])("never cuts an answer short: %j", (source, text) => {
		const passage = source.split(/(?<=\.) |\n/)[0] ?? "";
		expect(offered(source, text, passage)).toEqual([text]);
	});

	it.each([
		"**",
		"[](https://a.b)",
		"[^1]",
		"<!--flag: Check-->",
		"[][ref]",
		"[](https://en.wikipedia.org/wiki/Foo_(bar)_baz)",
		"![](https://a.b/(x)_y.png)",
	])("offers nothing for %j, which has no words", (text) => {
		expect(offered(PASSAGE, text)).toEqual([]);
	});
});

describe("Lab review", () => {
	const source =
		"---\ntitle: Draft\n---\n# The Obvious\n\nMuch of the struggle comes from balance. It all depends.\n\nThe core should be obvious.";

	it("finds the opening paragraph after frontmatter and headings", () => {
		const range = openingRange(source);
		expect(range && source.slice(range.from, range.to)).toBe(
			"Much of the struggle comes from balance. It all depends.",
		);
		expect(openingRange("# Only a heading\n")).toBeUndefined();
		const broken = openingRange("---\ntitle: a: b\n---\n\nThe text.");
		expect(broken).toEqual({ from: 21, to: 30 });
	});

	it("places findings exactly, keeps useful suggestions and caps openings", () => {
		const reply = JSON.stringify({
			assessment: "The opening states the tension but not the stakes.",
			openings: ["A", "B", "C", "D"],
			findings: [
				{
					text: "It all depends.",
					reason: "hedge",
					suggestion: "It depends on the product.",
				},
				{ text: "The core", reason: "vague", suggestion: "The core" },
				{ text: "missing text", reason: "invented" },
			],
		});
		const result = parseReview(reply, source, "opening");
		expect(result.assessment).toBe(
			"The opening states the tension but not the stakes.",
		);
		expect(result.openings).toEqual(["A", "B", "C"]);
		expect(
			result.findings.map((finding) => source.slice(finding.from, finding.to)),
		).toEqual(["It all depends.", "The core"]);
		expect(result.findings[0]?.suggestion).toBe("It depends on the product.");
		expect(result.findings[1]?.suggestion).toBeUndefined();
		expect(result.dropped).toBe(1);
		expect(parseReview(reply, source, "voice").openings).toEqual([]);
	});

	it("lets a proofread report more errors than an editorial review", () => {
		const words = Array.from({ length: 30 }, (_, index) => `wrong${index}x`);
		const reply = JSON.stringify({
			assessment: "Many errors.",
			findings: words.map((text) => ({ text, reason: "spelling" })),
		});
		const draft = words.join(" ");
		const proofread = parseReview(reply, draft, "proofread");
		expect(proofread.findings).toHaveLength(25);
		expect(proofread.dropped).toBe(5);
		expect(parseReview(reply, draft, "voice").findings).toHaveLength(8);
	});
});

describe("Lab metaphors", () => {
	const draft =
		"The gap is wide. Two overarching pillars undergird the plan. Mind the gap.";

	it("groups what is read together, in draft order, and keeps each group's own words", () => {
		const reply = JSON.stringify({
			groups: [
				{
					metaphors: [{ text: "gap", before: "Mind the", worn: true }],
					picture: "",
				},
				{
					metaphors: [
						{ text: "overarching pillars", before: "Two", worn: false },
						{ text: "undergird", before: "overarching pillars", worn: false },
						{ text: "not there" },
					],
					picture: "Two pillars arch over the plan and hold it up from below.",
					feeling: "  Neutral. ",
					real: "No: it cannot be above and below.",
					doubt: "A pillar cannot do both.",
				},
				{
					metaphors: [{ text: "gap", before: "The", worn: true }],
					doubt: "It fits; no doubt.",
					holds: true,
				},
				null,
			],
		});
		const result = parseMetaphors([reply], draft);
		expect(
			result.findings.map((f) => [
				draft.slice(f.from, f.to),
				f.group,
				f.worn,
				f.doubt,
			]),
		).toEqual([
			["gap", 0, true, undefined],
			["overarching pillars", 1, false, "A pillar cannot do both."],
			["undergird", 1, false, "A pillar cannot do both."],
			["gap", 2, true, undefined],
		]);
		expect(result.findings[0]?.from).toBe(draft.indexOf("gap"));
		expect(result.findings[1]?.reason).toContain("arch over the plan");
		expect(result.findings[1]?.feeling).toBe("Neutral.");
		expect(result.findings[1]?.real).toBe("No: it cannot be above and below.");
		expect(result.findings[0]).not.toHaveProperty("feeling");
		expect(result.dropped).toBe(1);
	});

	it("places a phrase the reply quotes loosely, in reading order", () => {
		const source =
			"Reasons flow. It’s a **wall**, then the walls flow. Ask why, and flow.";
		const metaphors = [
			{ text: "It's a", before: "" },
			{ text: "wall", before: "wrong words" },
			{ text: "flow", before: "not these" },
			{ text: "ask why", before: "" },
			{ text: "flow", before: "and" },
		];
		const result = parseMetaphors(
			[JSON.stringify({ groups: [{ metaphors, picture: "x" }] })],
			source,
		);
		expect(
			result.findings.map((f) => [f.from, source.slice(f.from, f.to)]),
		).toEqual([
			[source.indexOf("It’s"), "It’s a"],
			[source.indexOf("wall"), "wall"],
			[source.indexOf("flow. Ask"), "flow"],
			[source.indexOf("Ask"), "Ask why"],
			[source.lastIndexOf("flow"), "flow"],
		]);
		expect(result.dropped).toBe(0);
	});

	it("keeps the readable groups when one is broken or cut off", () => {
		const good = '{"metaphors":[{"text":"undergird"}],"picture":"x"}';
		const broken = '{"metaphors":[{"text":"gap","before "Mind"}],"picture":""}';
		for (const reply of [
			`{"groups":[${broken},${good}]}`,
			`{"groups":[${good},{"metaphors":[{"text":"gap"}`,
		]) {
			const result = parseMetaphors([reply], draft);
			expect(result.findings.map((f) => draft.slice(f.from, f.to))).toEqual([
				"undergird",
			]);
			expect(result.dropped).toBe(1);
		}
	});

	it("joins what several readings found and doubts only what most of them doubt", () => {
		const reading = (doubt: string, ...phrases: string[]) =>
			JSON.stringify({
				groups: [
					{
						metaphors: phrases.map((text) => ({ text })),
						picture: "Pillars.",
						doubt,
					},
				],
			});
		const joined = (...replies: string[]) =>
			parseMetaphors(replies, draft).findings.map((f) => [
				draft.slice(f.from, f.to),
				f.group,
				f.doubt,
			]);
		expect(
			joined(
				reading("Clash.", "pillars"),
				reading("", "overarching pillars", "undergird"),
				reading("Both ways.", "pillars", "undergird"),
			),
		).toEqual([
			["pillars", 0, "Clash."],
			["undergird", 0, "Clash."],
		]);
		expect(
			joined(
				reading("Clash.", "pillars"),
				reading("", "pillars"),
				"cut off",
				reading("", "wide"),
			),
		).toEqual([
			["wide", 0, undefined],
			["pillars", 1, undefined],
		]);
	});

	it("does not stop at what one reading in three marked without a doubt", () => {
		const reading = (doubt: string, ...phrases: string[]) =>
			JSON.stringify({
				groups: phrases.map((text) => ({
					metaphors: [{ text, worn: false }],
					picture: "A picture.",
					doubt,
				})),
			});
		const faint = (...replies: string[]) =>
			parseMetaphors(replies, draft).findings.map((f) => [
				draft.slice(f.from, f.to),
				f.group,
				f.worn,
			]);
		expect(
			faint(
				reading("", "wide", "undergird"),
				reading("", "undergird"),
				reading("Odd.", "Mind"),
			),
		).toEqual([
			["wide", 0, true],
			["undergird", 1, false],
			["Mind", 2, false],
		]);
		expect(faint(reading("", "wide"))).toEqual([["wide", 0, false]]);
	});

	it("gives the phrases of one sentence one stop, with the doubt about any of them", () => {
		const split = JSON.stringify({
			groups: [
				{ metaphors: [{ text: "overarching pillars" }], picture: "Fine." },
				{ metaphors: [{ text: "undergird" }], picture: "Bad.", doubt: "No." },
				{ metaphors: [{ text: "Mind" }], picture: "Other." },
			],
		});
		expect(
			parseMetaphors([split, split, split], draft).findings.map((f) => [
				draft.slice(f.from, f.to),
				f.group,
				f.reason,
				f.doubt,
			]),
		).toEqual([
			["overarching pillars", 0, "Bad.", "No."],
			["undergird", 0, "Bad.", "No."],
			["Mind", 1, "Other.", undefined],
		]);
	});

	it("adds a worn phrase most readings marked to the stop in its sentence", () => {
		const reading = JSON.stringify({
			groups: [
				{ metaphors: [{ text: "undergird" }], picture: "Held up." },
				{ metaphors: [{ text: "plan", worn: true }], picture: "" },
				{ metaphors: [{ text: "wide", worn: true }], picture: "" },
			],
		});
		expect(
			parseMetaphors([reading, reading, reading], draft).findings.map((f) => [
				draft.slice(f.from, f.to),
				f.group,
				f.reason,
			]),
		).toEqual([
			["wide", 0, ""],
			["undergird", 1, "Held up."],
			["plan", 1, "Held up."],
		]);
	});

	it("uses the readings that arrived and fails only when none did", async () => {
		const some = await readAll(3, async (index) => {
			if (index === 1) throw new Error("timeout");
			return index;
		});
		expect(some.reads).toEqual([0, 2]);
		await expect(
			readAll(2, async () => {
				throw new Error("down");
			}),
		).rejects.toThrow("down");
	});

	it("reports the reading with an unknown outcome when every reading fails", async () => {
		const refused = new OpenAI.APIError(429, undefined, "refused", undefined);
		const lost = new OpenAI.APIConnectionTimeoutError();
		await expect(
			readAll(2, async (index) => {
				throw index === 0 ? refused : lost;
			}),
		).rejects.toBe(lost);
	});

	it("keeps the result small enough to store beside a large draft", () => {
		const words = Array.from({ length: 900 }, (_, i) => `w${i}x`);
		const groups = (size: number) =>
			Array.from({ length: Math.ceil(words.length / size) }, (_, i) => ({
				metaphors: words
					.slice(i * size, (i + 1) * size)
					.map((text) => ({ text, worn: false })),
				picture: "\u0001".repeat(300),
				feeling: "\u0001".repeat(400),
				real: "\u0001".repeat(400),
				doubt: "\u0001".repeat(400),
				holds: false,
			}));
		const read = (size: number, source: string, saved = source) =>
			parseMetaphors([JSON.stringify({ groups: groups(size) })], source, saved);
		const bytes = (value: unknown) =>
			new TextEncoder().encode(JSON.stringify(value)).length;

		const draft = `${words.join(" ")}.`;
		const one = read(900, draft);
		expect(one.findings).toHaveLength(20);
		expect(one.dropped).toBe(880);

		const many = read(15, draft);
		expect(many.findings.length + many.dropped).toBe(900);
		expect(bytes(many)).toBeLessThan(260_000);

		const large = `${draft}\n\n${"é".repeat(470_000)}`;
		expect(bytes(large) + bytes(read(15, large))).toBeLessThan(1_040_000);
		expect(bytes(large) + bytes(read(15, draft, large))).toBeLessThan(
			1_040_000,
		);
	});

	it("refuses a reply without groups", () => {
		expect(() => parseMetaphors(["nothing"], draft)).toThrow();
		expect(() => parseMetaphors(['{"findings":[]}'], draft)).toThrow();
	});
});
