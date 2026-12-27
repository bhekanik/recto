import { describe, expect, it, vi } from "vitest";
import { splitFrontmatter } from "../../lib/markdown/frontmatter";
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
		if (replacement.endsWith("\n---")) {
			expect(splitFrontmatter(result.text).frontmatter).toBe("");
			expect(result.text).toContain("title: Title");
		} else {
			expect(result).toEqual(siblingOnly);
		}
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
