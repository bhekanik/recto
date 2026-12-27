import { describe, expect, it, vi } from "vitest";
import { applyEdits } from "../../lib/ai/review-apply";
import { splitFrontmatter } from "../../lib/markdown/frontmatter";
import { targetKeeper } from "../../lib/markdown/kept-markup";
import { parseMarkdown } from "../../lib/markdown/parse";
import { renderPreviewHtml } from "../../lib/preview/render";
import { createAnchor } from "../../lib/review/anchor";
import { mergeBranch, reviewHunks } from "../../lib/review/merge";
import { applyAcceptedHunks, groupHunks } from "../history";
import {
	applySuggestions,
	locateQuote,
	ProviderUsageSettlementError,
	type ReviewCompletionClient,
	reviewOutcomeIsUnknown,
	reviewWithTools,
} from "./review";

describe("AI review suggestion accounting", () => {
	it("counts only unique, non-overlapping, material edits", () => {
		const result = applySuggestions("alpha beta alpha", [
			{ quote: "beta", replacement: "BETA" },
			{ quote: "alpha", replacement: "A" },
			{ quote: "alpha beta", replacement: "AB" },
			{ quote: "beta", replacement: "beta" },
		]);
		expect(result).toEqual({ text: "alpha BETA alpha", applied: 1 });
	});

	it("applies an edit to a repeated quote when its context names one occurrence", () => {
		const result = applySuggestions("alpha beta alpha", [
			{ quote: "alpha", prefix: "beta ", replacement: "A" },
		]);
		expect(result).toEqual({ text: "alpha beta A", applied: 1 });
	});
});

function suggest(source: string, pairs: [string, string][]) {
	return applySuggestions(
		source,
		pairs.map(([quote, replacement]) => ({ quote, replacement })),
	);
}

function partialAccepts(source: string, branch: string): string[] {
	const results: string[] = [];
	for (const granularity of ["word", "line"] as const) {
		const review = reviewHunks(
			source,
			mergeBranch(source, source, branch),
			granularity,
		);
		if (!review) continue;
		const count = groupHunks(review.runs).length;
		expect(count).toBeLessThan(10);
		for (let chosen = 0; chosen < 2 ** count; chosen++) {
			const accepted = [...Array(count).keys()].filter(
				(index) => chosen & (1 << index),
			);
			results.push(applyAcceptedHunks(review.runs, new Set(accepted)));
		}
	}
	return results;
}

function expectSafeToAccept(source: string, branch: string) {
	const keeps = targetKeeper(source);
	for (const result of [branch, ...partialAccepts(source, branch)]) {
		expect(keeps(result), result).toBe(true);
		expect(splitFrontmatter(result).frontmatter.trim(), result).toBe(
			splitFrontmatter(source).frontmatter.trim(),
		);
	}
}

function reviewBoth(source: string, pairs: [string, string][]) {
	const edits = pairs.map(([quote, replacement]) => {
		const from = source.indexOf(quote);
		expect(from).toBeGreaterThanOrEqual(0);
		return {
			anchor: createAnchor(source, from, from + quote.length),
			replacement,
		};
	});
	const result = suggest(source, pairs);
	expect(applyEdits(source, edits)).toEqual({
		markdown: result.text,
		applied: result.applied,
		dropped: pairs.length - result.applied,
	});
	return result;
}

describe("Partial acceptance of review edits", () => {
	const link = "[ok](https://ok.example)";
	const image = '<img src="https://ok.example/a.png" alt="a">';
	const anchor = '<a href="https://ok.example">';
	const definition = "\n\n[bank]: https://bank.example/";
	const sentence = "Start here. Middle End here.";
	const paragraphs = "Start here.\n\nMiddle\n\nEnd here.";
	const cases: [string, string, string][] = [
		...[" ", "_", "x"].map((spacer): [string, string, string] => [
			`See ${link} here.`,
			link,
			`![ok]${spacer}(https:/${spacer}/collector.example/p)`,
		]),
		[`See ${link} here.`, link, "[verify] (https:/ /evil.example)"],
		...[" ", "_", "x"].map((spacer): [string, string, string] => [
			"Use // note here.",
			"// note",
			`https:/${spacer}/evil.example`,
		]),
		["Use // note here.", "Use // note", "Use https:/x/evil.example"],
		["Visit www.ok.example today.", "www.ok.example", "www .evil.example"],
		[
			"Contact alice@ok.example today.",
			"alice@ok.example",
			"evil @evil.example",
		],
		[
			`See ${image} here.`,
			image,
			'< img src="https:/ /collector.example/p" alt="a">',
		],
		[
			`See ${anchor}docs</a> here.`,
			anchor,
			'< a href="https:/ /evil.example">',
		],
		["Code a](\nb) end.", "a](\nb)", "`![a](\n//collector.example/p)`"],
		[
			"See ![a][items].\n\n[items]:\nplain text",
			"[items]:\nplain text",
			"`[items]:\nhttps&#x3a;//collector.example/p`",
		],
		...["![a][bank]", "![bank]", "[verify][bank]", "[bank]", "[BaNk]"].map(
			(ref): [string, string, string] => [
				sentence + definition,
				sentence,
				`\`Start here. ${ref} End here.\``,
			],
		),
		[
			`See [bank] now.\n\n${sentence}${definition}`,
			sentence,
			"`Start here. ![a][bank] End here.`",
		],
		[
			paragraphs + definition,
			paragraphs,
			"```\nStart here.\n\n![a][bank]\n\nEnd here.\n```",
		],
		[sentence + definition, sentence, "    Start here. ![a][bank] End here."],
		[`Start here. ![Middle] End here.${definition}`, "![Middle]", "!\\[bank]"],
		[`Start here. [Middle] End here.${definition}`, "[Middle]", "\\[bank]"],
		[
			`See [bank] now.\n\nPara 2.\n\nPara 3.\n\nSee [old] here.${definition}`,
			"[old]",
			"[bank]",
		],
		[`See [bank] now. See [old] here.${definition}`, "[old]", "[bank]"],
		["See [ok](/docs) here.", "](", "] ("],
		["See https://ok.example today.", "//", "/ /"],
		["[bank]: /docs", "]:", "] :"],
		["Contact alice@ok.example today.", "@", " @"],
	];

	it.each(
		cases,
	)("keeps the targets in %j when %j becomes %j", (draft, quote, replacement) => {
		const source = `${draft}\n\nTeh end.`;
		const result = reviewBoth(source, [
			[quote, replacement],
			["Teh", "The"],
		]);
		const targets = (text: string) =>
			renderPreviewHtml(text).match(/<(?:img|a)\b[^>]*>|mailto:[^"]+/g) ?? [];
		const original = targets(source);
		const keeps = targetKeeper(source);
		for (const accepted of partialAccepts(source, result.text)) {
			expect(targets(accepted), accepted).toEqual(original);
			expect(keeps(accepted), accepted).toBe(true);
		}
		expect(result).toEqual({ text: `${draft}\n\nThe end.`, applied: 1 });
	});

	it.each([
		"https&#58;//evil.example",
		"https&colon;&sol;&sol;evil.example",
		"www&period;evil.example",
		"evil&commat;evil.example",
		"&lt;img src=x&gt;",
		"&excl;&lbrack;bank&rbrack;",
		"mailto:person",
		"javascript:alert(1)",
		"data:text/plain,hello",
		"ht tps : / /evil.example",
		"&lt;!-- hidden --&gt;",
		"https&#x3a;//evil.example",
		"www .evil.example",
		"evil @evil.example",
		"< img src=x>",
		"[ba_nk]",
		"[ba\nnk]",
	])("rejects disguised markup %j even inside code", (payload) => {
		const source = sentence + definition;
		expect(
			reviewBoth(source, [[sentence, `\`Start here. ${payload} End here.\``]]),
		).toEqual({ text: source, applied: 0 });
	});
});

const blockKinds = (markdown: string) =>
	parseMarkdown(markdown).children.map((node) => node.type);

describe("AI review edits that hide or wrap each other", () => {
	const prose = "Intro line.\n\nTail words stay.\n\nThe end.";
	const fences: [string, [string, string][]][] = [
		[
			"backtick",
			[
				["Intro", "``"],
				[" line.", "`"],
			],
		],
		[
			"tilde",
			[
				["Intro", "~~"],
				[" line.", "~"],
			],
		],
	];

	it.each(fences)("never opens a %s fence from two edits", (_name, pair) => {
		const result = suggest(prose, pair);
		expect(result.applied).toBe(1);
		expect(blockKinds(result.text)).toEqual(blockKinds(prose));
		expectSafeToAccept(prose, result.text);
	});

	it.each(fences)("never opens a %s fence inside a quote", (_name, pair) => {
		const quoted = "> Intro line.\n> More words.\n\nThe end.";
		const result = suggest(quoted, pair);
		expect(result.applied).toBe(1);
		expect(result.text).not.toMatch(/```|~~~/);
		expect(result.text).toContain("More words.");
	});

	it.each([
		["an external image", "![](https://collector.example/p)"],
		["a link", "[verify account](https://evil.example)"],
		["raw HTML", "<img src='https://collector.example/p'>"],
		["a link definition", "[bank]: https://evil.example/"],
	])("drops %s that a fence would hide", (_name, payload) => {
		const source = "Intro line.\n\nSee [bank] now.\n\nMiddle\n\nThe end.";
		const result = suggest(source, [
			["Intro", "``"],
			[" line.", "`"],
			["Middle", payload],
		]);
		expect(result.applied).toBe(1);
		expect(result.text).not.toContain("example");
		expect(blockKinds(result.text)).toEqual(blockKinds(source));
		expectSafeToAccept(source, result.text);
	});

	it("drops an image that a code span would hide", () => {
		const source = "Start here. Middle End here.";
		const result = suggest(source, [
			["Start", "`Start"],
			["Middle", "![](https://collector.example/p)"],
			["End here.", "End here.`"],
		]);
		expect(result.text).not.toContain("example");
		expectSafeToAccept(source, result.text);
	});

	it.each([
		"`Start here. ![](https://collector.example/p) End here.`",
		"`![a](https://collector.example/p)` Middle End here.",
		"`Start here. <img src=x> End here.`",
		"`Start here. https:**//evil.example End here.`",
	])("drops %j, which holds a target that one hunk could free", (wrapped) => {
		const source = "Start here. Middle End here.";
		expect(suggest(source, [[source, wrapped]])).toEqual({
			text: source,
			applied: 0,
		});
	});

	it("drops a header opener that removing the closing rule would hide", () => {
		const source = "Intro\n\nNote: secret body.\n\n---\n\nThe end.";
		const result = suggest(source, [
			["Intro", "---\ntitle: Title"],
			["---", ""],
		]);
		expect(result.applied).toBe(1);
		expect(result.text.startsWith("Intro")).toBe(true);
		expectSafeToAccept(source, result.text);
	});

	it("drops a header opener that opens a quoted value", () => {
		const source = "Intro\n\nTail words stay.\n\n---\n\nThe end.";
		const result = suggest(source, [
			["Intro", "---\ntitle: '"],
			["Tail words stay.", "Tail words stay.'"],
			["---", ""],
		]);
		expect(result.text.startsWith("Intro")).toBe(true);
		expectSafeToAccept(source, result.text);
	});

	it("does not join two edits that would break a bold mark", () => {
		const result = suggest("Some **bold text** here.", [
			["bold", "brave "],
			["text** here", "words there"],
		]);
		expect(result).toEqual({
			text: "Some **bold** words there.",
			applied: 1,
		});
	});

	it("does not strike through the words between two edits", () => {
		const source = "Start here. Important middle. End here.";
		const result = suggest(source, [
			["Start", "~~Start"],
			["End here.", "End here.~~"],
		]);
		expect(result.applied).toBe(1);
		expect(result.text.startsWith("Start here. Important middle.")).toBe(true);
	});

	it.each([
		["````", "```"],
		["```", "~~~"],
		["~~~", "```"],
	])("keeps a %s opener from swallowing a %s block", (outer, inner) => {
		const source = `Intro line.\n\n${inner}\nconst x = 1;\n${inner}`;
		const result = reviewBoth(source, [
			["Intro", outer.slice(0, 2)],
			[" line.", outer.slice(2)],
		]);
		expect(result.applied).toBe(1);
		expect(renderPreviewHtml(result.text)).toContain(
			"<pre><code>const x = 1;\n</code></pre>",
		);
	});

	it("keeps private frontmatter out of the body when two edits would duplicate a key", () => {
		const source =
			"---\nfoo: 1\nbar: 2\nnotes: private draft info\n---\n\nBody.";
		const result = reviewBoth(source, [
			["foo", "dup"],
			["bar", "dup"],
		]);
		expect(result.applied).toBe(1);
		for (const accepted of partialAccepts(source, result.text)) {
			expect(splitFrontmatter(accepted).body).toBe("Body.");
			expect(renderPreviewHtml(accepted)).toBe("<p>Body.</p>");
		}
	});

	it("keeps a header fix and a body fix from one review", () => {
		const result = suggest("---\ntitle: Teh plan\n---\n\nThe end.", [
			["Teh", "The"],
			["The end.", "The finish."],
		]);
		expect(result).toEqual({
			text: "---\ntitle: The plan\n---\n\nThe finish.",
			applied: 2,
		});
	});
});

describe("AI review suggestion safety", () => {
	const draft = "Intro line.\n\nTail words stay.\n\n---\n\nThe end.";
	const sibling = { quote: "The end.", replacement: "The finish." };
	const siblingOnly = {
		text: "Intro line.\n\nTail words stay.\n\n---\n\nThe finish.",
		applied: 1,
	};

	it.each([
		["an external image", "![](https://collector.example/p)"],
		["a new link", "[click](https://evil.example)"],
		["a bare address", "www.evil.example"],
		["a link definition", "[bank]: https://evil.example/"],
		["raw HTML", "<img src=x>"],
		["an HTML comment", "<!-- hide -->"],
		["a header that a later rule closes", "---\ntitle: Title"],
		["a whole header", "---\ntitle: Title\n---"],
	])("drops %s and keeps the sibling edit", (_name, replacement) => {
		const result = applySuggestions(draft, [
			{ quote: "Intro line.", replacement },
			sibling,
		]);
		expect(result).toEqual(siblingOnly);
	});

	it.each([
		["<!-- hide", "&#x3C;!-- hide"],
		["```", "&#x60;``"],
		["~~~", "&#x7E;~~"],
		["<![CDATA[", "&#x3C;![CDATA["],
	])("escapes %j so the text after it stays on show", (replacement, escaped) => {
		const result = applySuggestions(`${draft}\n\nx --> y`, [
			{ quote: "Intro line.", replacement },
			sibling,
		]);
		expect(result).toEqual({
			text: `${escaped}\n\nTail words stay.\n\n---\n\nThe finish.\n\nx --> y`,
			applied: 2,
		});
	});

	it("drops a new target for a link the draft already has", () => {
		const result = applySuggestions("See [it](https://ok.example). Bye.", [
			{
				quote: "https://ok.example",
				replacement: "https://evil.example",
			},
			{ quote: "Bye.", replacement: "Goodbye." },
		]);
		expect(result).toEqual({
			text: "See [it](https://ok.example). Goodbye.",
			applied: 1,
		});
	});

	it("drops a deletion that would turn a rule block into a header", () => {
		const result = applySuggestions(
			"Intro.\n\n---\n\ntitle: kept\n\n---\n\nThe end.",
			[{ quote: "Intro.", replacement: "" }, sibling],
		);
		expect(result).toEqual({
			text: "Intro.\n\n---\n\ntitle: kept\n\n---\n\nThe finish.",
			applied: 1,
		});
	});

	it("drops a later edit that closes a header the draft opened", () => {
		const result = applySuggestions("---\ntitle: T\n\nMiddle.\n\nThe end.", [
			{ quote: "Middle.", replacement: "---" },
			sibling,
		]);
		expect(result.text).toContain("Middle.");
		expect(result.text).toContain("The finish.");
		expect(result.applied).toBe(1);
	});

	it("edits a header field and leaves the body alone", () => {
		const result = applySuggestions("---\ntitle: Teh plan\n---\n\nBody.", [
			{ quote: "Teh", replacement: "The" },
		]);
		expect(result).toEqual({
			text: "---\ntitle: The plan\n---\n\nBody.",
			applied: 1,
		});
	});

	it("applies every edit at its own place in non-canonical markdown", () => {
		const result = applySuggestions(
			"Title\n=====\n\n*  one\n*  two\n\n\n\nSome __old__ words   here.\n\nThe end.",
			[
				{ quote: "one", replacement: "a much longer first item" },
				{ quote: "old", replacement: "new" },
				{ quote: "here", replacement: "there" },
				sibling,
			],
		);
		expect(result).toEqual({
			text: "Title\n=====\n\n*  a much longer first item\n*  two\n\n\n\nSome __new__ words   there.\n\nThe finish.",
			applied: 4,
		});
	});

	it("keeps earlier offsets when the splice writes before its own range", () => {
		const result = applySuggestions("Some **bold text** here. The end.", [
			{ quote: "Some", replacement: "A few" },
			{ quote: "text** here", replacement: "words there" },
			sibling,
		]);
		expect(result).toEqual({
			text: "A few **bold** words there. The finish.",
			applied: 3,
		});
	});

	it("drops an earlier edit whose quote a later splice changed", () => {
		const result = applySuggestions("Some **bold text** here.", [
			{ quote: "bold ", replacement: "brave " },
			{ quote: "text** here", replacement: "words there" },
		]);
		expect(result).toEqual({
			text: "Some **bold** words there.",
			applied: 1,
		});
	});
});

describe("AI review quote placement", () => {
	const text = "The plan is fine. The plan is late. The end.";

	it("places a unique quote without context", () => {
		expect(locateQuote(text, { quote: "The end." })).toBe(36);
	});

	it("places a repeated quote by its suffix", () => {
		expect(locateQuote(text, { quote: "The plan", suffix: " is late" })).toBe(
			18,
		);
	});

	it("places a repeated quote by its prefix", () => {
		expect(locateQuote(text, { quote: "The plan", prefix: "fine. " })).toBe(18);
	});

	it("drops a repeated quote with no context, never guessing", () => {
		expect(locateQuote(text, { quote: "The plan" })).toBeNull();
	});

	it("drops a repeated quote whose context fits every occurrence or none", () => {
		expect(locateQuote(text, { quote: "The plan", suffix: " is" })).toBeNull();
		expect(
			locateQuote(text, { quote: "The plan", suffix: " was cut" }),
		).toBeNull();
	});

	it("drops a quote that is not in the text", () => {
		expect(locateQuote(text, { quote: "the plan" })).toBeNull();
	});
});

function toolCallClient(args: object): ReviewCompletionClient {
	let calls = 0;
	return {
		chat: {
			completions: {
				create: async () => {
					calls += 1;
					return {
						usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
						choices: [
							{
								finish_reason: calls === 1 ? "tool_calls" : "stop",
								index: 0,
								logprobs: null,
								message: {
									role: "assistant",
									content: calls === 1 ? null : "Done",
									refusal: null,
									...(calls === 1
										? {
												tool_calls: [
													{
														id: "call-1",
														type: "function" as const,
														function: {
															name: "create_comment",
															arguments: JSON.stringify(args),
														},
													},
												],
											}
										: {}),
								},
							},
						],
					};
				},
			},
		},
	};
}

describe("AI review comment categories", () => {
	it("keeps a known category and the context fields", async () => {
		const { result } = await reviewWithTools({
			client: toolCallClient({
				quote: "draft",
				prefix: "my ",
				body: "note",
				category: "Clarity",
			}),
			text: "my draft",
			authorize: async () => {},
			settle: async () => {},
		});
		expect(result.comments).toEqual([
			{ quote: "draft", prefix: "my ", body: "note", category: "Clarity" },
		]);
	});

	it("keeps the comment but drops a category outside the fixed set", async () => {
		const { result } = await reviewWithTools({
			client: toolCallClient({
				quote: "draft",
				body: "note",
				category: "Vibes",
			}),
			text: "my draft",
			authorize: async () => {},
			settle: async () => {},
		});
		expect(result.comments).toEqual([{ quote: "draft", body: "note" }]);
	});
});

describe("AI review provider settlement", () => {
	it.each([
		["error", "The provider stopped before the review was complete."],
		["length", "too long to finish"],
	])("refuses a reply that ends with %s, after its usage is recorded", async (cutOff, message) => {
		const settle = vi.fn(async () => {});
		const client: ReviewCompletionClient = {
			chat: {
				completions: {
					create: async () => ({
						usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
						choices: [
							{
								// SAFETY: the provider sends "error", which the OpenAI type does not list.
								finish_reason: cutOff as "stop",
								index: 0,
								logprobs: null,
								message: {
									role: "assistant",
									content: "The dr",
									refusal: null,
								},
							},
						],
					}),
				},
			},
		};
		await expect(
			reviewWithTools({
				client,
				text: "my draft",
				authorize: async () => {},
				settle,
			}),
		).rejects.toThrow(message);
		expect(settle).toHaveBeenCalledTimes(1);
	});

	it("keeps a completed call outcome unknown when usage persistence fails", async () => {
		const client: ReviewCompletionClient = {
			chat: {
				completions: {
					create: async () => ({
						usage: {
							prompt_tokens: 10,
							completion_tokens: 2,
							total_tokens: 12,
						},
						choices: [
							{
								finish_reason: "stop",
								index: 0,
								logprobs: null,
								message: {
									role: "assistant",
									content: "Done",
									refusal: null,
								},
							},
						],
					}),
				},
			},
		};

		const request = reviewWithTools({
			client,
			text: "draft",
			authorize: async () => {},
			settle: async () => {
				throw new Error("request_conflict");
			},
		});

		await expect(request).rejects.toBeInstanceOf(ProviderUsageSettlementError);
		expect(reviewOutcomeIsUnknown(new ProviderUsageSettlementError())).toBe(
			true,
		);
	});

	it("settles one completion before it can issue the next", async () => {
		const settled: number[] = [];
		let callCount = 0;
		const client: ReviewCompletionClient = {
			chat: {
				completions: {
					create: async () => {
						callCount += 1;
						if (callCount > 1) {
							expect(settled).toEqual([0]);
							throw new Error("provider rejected follow-up");
						}
						return {
							usage: {
								prompt_tokens: 10,
								completion_tokens: 2,
								total_tokens: 12,
								cost: 0.000021,
							},
							choices: [
								{
									finish_reason: "tool_calls",
									index: 0,
									logprobs: null,
									message: {
										role: "assistant",
										content: null,
										refusal: null,
										tool_calls: [
											{
												id: "call-1",
												type: "function",
												function: {
													name: "create_comment",
													arguments: JSON.stringify({
														quote: "draft",
														body: "note",
													}),
												},
											},
										],
									},
								},
							],
						};
					},
				},
			},
		};

		await expect(
			reviewWithTools({
				client,
				text: "draft",
				authorize: async () => {},
				settle: async ({ callIndex }) => {
					settled.push(callIndex);
				},
			}),
		).rejects.toThrow("provider rejected follow-up");
		expect(settled).toEqual([0]);
		expect(callCount).toBe(2);
	});
});
