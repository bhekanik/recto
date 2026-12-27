"use node";

import { ConvexError, v } from "convex/values";
import type OpenAI from "openai";
import { z } from "zod";
import {
	applyGuardedEdits,
	isSafeReviewAccept,
} from "../../lib/ai/guarded-edits";
import { splitFrontmatter } from "../../lib/markdown/frontmatter";
import { aiLanguageInstruction } from "../../lib/proofing/variety";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action } from "../_generated/server";
import { resolveCredential } from "./credentials";
import { aiError, DRAFT_TOO_LONG, errorCode, isTextTooLong } from "./errors";
import {
	AI_CHAT_MODEL,
	createProvider,
	flushProvider,
	nameRefusal,
	type ProviderUsage,
	ProviderUsageSettlementError,
	parseProviderUsage,
	providerOutcomeIsUnknown,
} from "./provider";
import {
	MAX_AI_TEXT_BYTES,
	requestHash,
	requireActionUserId,
	utf8Length,
	validateRequestIdentity,
	verifySource,
} from "./request";

/** The model's pointer into the draft. `prefix`/`suffix` pick one occurrence of a repeated quote. */
type QuoteAnchor = { quote: string; prefix?: string; suffix?: string };
type Comment = QuoteAnchor & { body: string; category?: ReviewCategory };
type Suggestion = QuoteAnchor & { replacement: string };
type ReviewResult = { comments: Comment[]; suggestions: Suggestion[] };
type AiReviewSummary = {
	commentsPlaced: number;
	commentsTotal: number;
	commentsDropped: number;
	editsPlaced: number;
	editsTotal: number;
	editsDropped: number;
	branchId: Id<"reviewBranches"> | null;
};
type AppliedSuggestions = { text: string; applied: number };
export type ReviewCompletionClient = {
	chat: {
		completions: {
			create: (
				body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
				options?: { signal?: AbortSignal },
			) => Promise<
				Pick<OpenAI.Chat.Completions.ChatCompletion, "choices" | "usage">
			>;
		};
	};
};

export { ProviderUsageSettlementError } from "./provider";

export function reviewOutcomeIsUnknown(error: Error): boolean {
	return providerOutcomeIsUnknown(error);
}

const MAX_REVIEW_TOKENS = 4_000;
const MAX_REVIEW_ITERATIONS = 8;
const MAX_REVIEW_ITEMS = 100;

// A fixed set so the `[Category]` label on stored comments stays consistent
// across runs instead of drifting with the model's wording.
const REVIEW_CATEGORIES = [
	"Clarity",
	"Pacing",
	"Structure",
	"Tone",
	"Argument",
	"Grammar",
] as const;
type ReviewCategory = (typeof REVIEW_CATEGORIES)[number];

const REVIEW_SYSTEM = [
	"You are a sharp, kind developmental editor reviewing a Markdown draft the way",
	"a human reviewer would: pointing at exact words, not vague impressions.",
	"",
	"Leave feedback by calling tools, not by writing prose:",
	"- `create_comment` for a span that is weak, unclear, or dragging, and why.",
	"- `suggest_edit` for a concrete replacement of a span.",
	"Make one tool call per distinct piece of feedback.",
	"",
	"Rules for `quote`:",
	"- It must be an exact substring of the draft, copied character for character.",
	"  Do not paraphrase, fix typos, add or strip Markdown, or use an ellipsis. A",
	"  quote that is not an exact substring is discarded.",
	"- Keep it short: a phrase or a sentence, not paragraphs.",
	"- When the quote is short or could appear more than once, also give `prefix`",
	"  and `suffix`: up to 40 characters copied verbatim from immediately before and",
	"  after the quote. A repeated quote without them is discarded.",
	"",
	"When the useful feedback is recorded, reply with a one-line summary and stop",
	"calling tools. If the draft needs no changes, call no tools and say so.",
].join("\n");

const anchorProperties = {
	quote: {
		type: "string",
		description: "Exact substring of the draft this attaches to.",
	},
	prefix: {
		type: "string",
		description:
			"Up to 40 characters immediately before the quote, verbatim. Required when the quote repeats.",
	},
	suffix: {
		type: "string",
		description: "Up to 40 characters immediately after the quote, verbatim.",
	},
} as const;

const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
	{
		type: "function",
		function: {
			name: "create_comment",
			description: "Leave one editorial comment anchored to an exact quote.",
			parameters: {
				type: "object",
				properties: {
					...anchorProperties,
					body: { type: "string" },
					category: { type: "string", enum: REVIEW_CATEGORIES },
				},
				required: ["quote", "body"],
				additionalProperties: false,
			},
		},
	},
	{
		type: "function",
		function: {
			name: "suggest_edit",
			description: "Suggest a replacement for an exact quote.",
			parameters: {
				type: "object",
				properties: {
					...anchorProperties,
					replacement: { type: "string" },
				},
				required: ["quote", "replacement"],
				additionalProperties: false,
			},
		},
	},
];

const anchorArgs = {
	quote: z.string().min(1),
	prefix: z.string().optional(),
	suffix: z.string().optional(),
};
const commentToolArgsSchema = z.object({
	...anchorArgs,
	body: z.string().trim().min(1),
	// An off-list category costs the label, not the comment.
	category: z
		.string()
		.optional()
		.transform((value) => REVIEW_CATEGORIES.find((known) => known === value)),
});
const suggestionToolArgsSchema = z.object({
	...anchorArgs,
	replacement: z.string(),
});
const reviewSummarySchema = z.object({
	commentsPlaced: z.number(),
	commentsTotal: z.number(),
	commentsDropped: z.number(),
	editsPlaced: z.number(),
	editsTotal: z.number(),
	editsDropped: z.number(),
	branchId: z.string().nullable(),
});

function parseJson<S extends z.ZodType>(
	raw: string,
	schema: S,
): z.output<S> | null {
	try {
		const parsed = schema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

function addUsage(
	total: ProviderUsage,
	value: OpenAI.CompletionUsage | undefined,
): void {
	const next = parseProviderUsage(value);
	total.promptTokens += next.promptTokens;
	total.completionTokens += next.completionTokens;
	total.reasoningTokens += next.reasoningTokens;
	total.costMicros += next.costMicros;
}

export async function reviewWithTools(args: {
	client: ReviewCompletionClient;
	text: string;
	signal?: AbortSignal;
	authorize: () => Promise<void>;
	settle: (args: {
		callIndex: number;
		usage: ProviderUsage;
		latencyMs: number;
	}) => Promise<void>;
}): Promise<{ result: ReviewResult; usage: ProviderUsage }> {
	const comments: Comment[] = [];
	const suggestions: Suggestion[] = [];
	const usage: ProviderUsage = {
		promptTokens: 0,
		completionTokens: 0,
		reasoningTokens: 0,
		costMicros: 0,
	};
	const languageNote = aiLanguageInstruction(
		splitFrontmatter(args.text).meta.lang,
	);
	const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
		{
			role: "system",
			content: languageNote
				? `${REVIEW_SYSTEM}\n\n${languageNote}`
				: REVIEW_SYSTEM,
		},
		{ role: "user", content: args.text },
	];
	for (let iteration = 0; iteration < MAX_REVIEW_ITERATIONS; iteration += 1) {
		if (args.signal?.aborted) throw new DOMException("Aborted", "AbortError");
		await args.authorize();
		const callStartedAt = Date.now();
		const completion = await args.client.chat.completions.create(
			{
				model: AI_CHAT_MODEL,
				max_tokens: MAX_REVIEW_TOKENS,
				messages,
				tools,
				tool_choice: "auto",
			},
			{ signal: args.signal },
		);
		const callUsage = parseProviderUsage(completion.usage);
		addUsage(usage, completion.usage);
		try {
			await args.settle({
				callIndex: iteration,
				usage: callUsage,
				latencyMs: Date.now() - callStartedAt,
			});
		} catch {
			throw new ProviderUsageSettlementError();
		}
		const choice = completion.choices[0];
		const finishReason: string | null | undefined = choice?.finish_reason;
		if (finishReason === "error") {
			throw new Error("The provider stopped before the review was complete.");
		}
		if (finishReason === "length") aiError("ai_text_too_long", DRAFT_TOO_LONG);
		const message = choice?.message;
		const calls = message?.tool_calls ?? [];
		if (!message || calls.length === 0) break;
		messages.push(message);
		for (const call of calls) {
			let acknowledgement = "ignored";
			if (call.type === "function") {
				if (call.function.name === "create_comment") {
					const comment = parseJson(
						call.function.arguments,
						commentToolArgsSchema,
					);
					if (comment && comments.length < MAX_REVIEW_ITEMS) {
						comments.push(comment);
						acknowledgement = "recorded";
					}
				} else if (call.function.name === "suggest_edit") {
					const suggestion = parseJson(
						call.function.arguments,
						suggestionToolArgsSchema,
					);
					if (suggestion && suggestions.length < MAX_REVIEW_ITEMS) {
						suggestions.push(suggestion);
						acknowledgement = "recorded";
					}
				}
			}
			messages.push({
				role: "tool",
				tool_call_id: call.id,
				content: acknowledgement,
			});
		}
	}
	return { result: { comments, suggestions }, usage };
}

/**
 * Offset of the one occurrence the model pointed at, or null. A repeated quote
 * is placed only when its prefix/suffix match exactly one occurrence verbatim.
 * No fuzzy scoring: a dropped item is counted and shown, a misplaced edit
 * rewrites the wrong sentence.
 */
export function locateQuote(text: string, anchor: QuoteAnchor): number | null {
	const offsets: number[] = [];
	for (
		let at = text.indexOf(anchor.quote);
		at >= 0;
		at = text.indexOf(anchor.quote, at + 1)
	) {
		offsets.push(at);
	}
	if (offsets.length <= 1) return offsets[0] ?? null;
	const prefix = anchor.prefix ?? "";
	const suffix = anchor.suffix ?? "";
	if (!prefix && !suffix) return null;
	const matches = offsets.filter(
		(at) =>
			text.slice(0, at).endsWith(prefix) &&
			text.slice(at + anchor.quote.length).startsWith(suffix),
	);
	return matches.length === 1 ? (matches[0] ?? null) : null;
}

export function applySuggestions(
	text: string,
	suggestions: Suggestion[],
): AppliedSuggestions {
	const edits = suggestions
		.map((suggestion) => {
			const from = locateQuote(text, suggestion);
			return from === null
				? null
				: {
						from,
						to: from + suggestion.quote.length,
						replacement: suggestion.replacement,
					};
		})
		.filter((edit) => edit !== null);
	const { markdown, applied } = applyGuardedEdits(text, edits);
	return { text: markdown, applied };
}

export const run = action({
	args: {
		requestId: v.string(),
		documentId: v.id("documents"),
		sourceNodeId: v.string(),
		sourceHash: v.string(),
		text: v.string(),
		platform: v.string(),
		traceContent: v.boolean(),
	},
	handler: async (ctx, args): Promise<AiReviewSummary> => {
		validateRequestIdentity(args.requestId);
		if (
			args.text.trim().length === 0 ||
			utf8Length(args.text) > MAX_AI_TEXT_BYTES ||
			args.sourceHash.length !== 64
		) {
			aiError("invalid_argument", "Invalid AI review request.");
		}
		const userId = await requireActionUserId(ctx);
		const sourceMarkdown = await verifySource(ctx, { ...args, userId });
		if (args.text !== sourceMarkdown) {
			aiError("document_changed", "The review text does not match the draft.");
		}
		const hash = await requestHash({
			kind: "review",
			documentId: args.documentId,
			sourceNodeId: args.sourceNodeId,
			sourceHash: args.sourceHash,
			text: args.text,
		});
		const begun = await ctx.runMutation(internal.ai.runs.begin, {
			userId,
			requestId: args.requestId,
			kind: "review",
			documentId: args.documentId,
			sourceNodeId: args.sourceNodeId,
			sourceHash: args.sourceHash,
			expectedSourceMarkdown: sourceMarkdown,
			requestHash: hash,
			model: AI_CHAT_MODEL,
		});
		if (begun.replay) {
			if (begun.run.status === "succeeded" && begun.run.output) {
				const value = parseJson(begun.run.output, reviewSummarySchema);
				if (value) {
					const branchId =
						value.branchId === null
							? null
							: await ctx.runQuery(internal.ai.runs.normalizeReviewBranchId, {
									value: value.branchId,
								});
					if (value.branchId !== null && branchId === null) {
						aiError(
							"request_outcome_unknown",
							"The stored review result is unreadable.",
						);
					}
					return {
						...value,
						branchId,
					};
				}
				aiError(
					"request_outcome_unknown",
					"The stored review result is unreadable.",
				);
			}
			aiError(
				"request_outcome_unknown",
				"This review may already have reached the provider.",
			);
		}
		const runId = begun.run._id;
		let provider: Awaited<ReturnType<typeof createProvider>>;
		try {
			const credential = await resolveCredential(ctx, userId);
			provider = await createProvider({
				apiKey: credential.apiKey,
				userId,
				kind: "review",
				keySource: credential.source,
				documentId: args.documentId,
				platform: args.platform,
				traceContent: args.traceContent,
				traceAllowed: async () =>
					await ctx.runQuery(internal.ai.runs.traceAllowed, { runId, userId }),
			});
			const started = await ctx.runMutation(
				internal.ai.runs.markProviderStarted,
				{
					runId,
					userId,
					keySource: credential.source,
					expectedSourceMarkdown: sourceMarkdown,
				},
			);
			if (!started.started) {
				aiError("request_conflict", "The AI request was superseded.");
			}
		} catch (error) {
			const failure =
				error instanceof Error ? error : new Error("AI setup failed");
			await ctx.runMutation(internal.ai.runs.finishError, {
				runId,
				userId,
				errorCode: errorCode(failure),
				outcomeUnknown: false,
			});
			throw error;
		}
		try {
			const { result } = await reviewWithTools({
				client: provider.client,
				text: args.text,
				authorize: async () => {
					const next = await ctx.runMutation(
						internal.ai.runs.authorizeNextCall,
						{ runId, userId, expectedSourceMarkdown: sourceMarkdown },
					);
					if (!next.authorized) {
						throw new ConvexError({ code: next.code, message: next.message });
					}
				},
				settle: async (call) => {
					const recorded = await ctx.runMutation(internal.ai.runs.recordUsage, {
						runId,
						userId,
						callIndex: call.callIndex,
						usage: {
							...call.usage,
							latencyMs: call.latencyMs,
							langsmithRunId: provider.langsmithRunId,
						},
					});
					if (!recorded.recorded) {
						aiError("request_conflict", "The AI request was superseded.");
					}
				},
			});
			const comments = result.comments.flatMap((comment) => {
				const offset = locateQuote(args.text, comment);
				if (offset === null) return [];
				return [
					{
						anchor: {
							quote: comment.quote,
							prefix: args.text.slice(Math.max(0, offset - 32), offset),
							suffix: args.text.slice(
								offset + comment.quote.length,
								offset + comment.quote.length + 32,
							),
							offsetHint: offset,
						},
						body: comment.category
							? `[${comment.category}] ${comment.body}`
							: comment.body,
					},
				];
			});
			const suggestions = applySuggestions(args.text, result.suggestions);
			const applied = await ctx.runMutation(internal.review.applyAiReview, {
				runId,
				userId,
				documentId: args.documentId,
				sourceNodeId: args.sourceNodeId,
				sourceText: args.text,
				comments,
				commentsTotal: result.comments.length,
				branchMarkdown:
					suggestions.text === args.text ? undefined : suggestions.text,
				editsApplied: suggestions.applied,
				editsTotal: result.suggestions.length,
				langsmithRunId: provider.langsmithRunId,
			});
			const summary: AiReviewSummary = {
				commentsPlaced: applied.commentsPlaced,
				commentsTotal: applied.commentsTotal,
				commentsDropped: applied.commentsDropped,
				editsPlaced: applied.editsPlaced,
				editsTotal: applied.editsTotal,
				editsDropped: applied.editsDropped,
				branchId: applied.branchId,
			};
			if (!applied.applicable) {
				aiError(
					"document_changed",
					"The provider completed, but the review is no longer applicable.",
				);
			}
			return summary;
		} catch (error) {
			const failure =
				error instanceof Error ? error : new Error("AI review failed");
			const reported = nameRefusal(failure, provider.keySource);
			await ctx.runMutation(internal.ai.runs.finishError, {
				runId,
				userId,
				errorCode: errorCode(reported),
				outcomeUnknown: reviewOutcomeIsUnknown(failure),
				refused: isTextTooLong(failure),
			});
			throw reported;
		} finally {
			await flushProvider(provider);
		}
	},
});

const UNSAFE_ACCEPT_MESSAGE =
	"This selection would add a link, image, HTML, or broken formatting, so nothing was applied.";

const reviewedValidator = v.object({
	branchHeadNodeId: v.string(),
	headNodeId: v.string(),
	updatedAt: v.number(),
});

const diffGranularityValidator = v.union(v.literal("word"), v.literal("line"));

export const acceptBranch = action({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
		reviewed: v.optional(reviewedValidator),
	},
	handler: async (
		ctx,
		args,
	): Promise<{ newNodeId: string | null; markdown: string }> => {
		await requireActionUserId(ctx);
		const prepared = await ctx.runQuery(
			internal.review.prepareAcceptBranch,
			args,
		);
		if (!isSafeReviewAccept(prepared.ownerBase, prepared.merged)) {
			throw new ConvexError({
				code: "review_unsafe_edit",
				message: UNSAFE_ACCEPT_MESSAGE,
			});
		}
		return await ctx.runMutation(internal.review.commitAcceptBranch, {
			...args,
			expectedOwnerHeadNodeId: prepared.ownerHeadNodeId,
			expectedBranchHeadNodeId: prepared.branchHeadNodeId,
			expectedOwnerUpdatedAt: prepared.ownerUpdatedAt,
			expectedMerged: prepared.merged,
		});
	},
});

export const acceptHunks = action({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
		granularity: diffGranularityValidator,
		acceptedHunks: v.array(v.number()),
		acceptedConflicts: v.optional(v.array(v.number())),
		reviewed: v.optional(reviewedValidator),
	},
	handler: async (
		ctx,
		args,
	): Promise<{
		newNodeId: string | null;
		markdown: string;
		acceptedCount: number;
		hunkCount: number;
	}> => {
		await requireActionUserId(ctx);
		const prepared = await ctx.runQuery(
			internal.review.prepareAcceptHunks,
			args,
		);
		if (!isSafeReviewAccept(prepared.ownerBase, prepared.merged)) {
			throw new ConvexError({
				code: "review_unsafe_edit",
				message: UNSAFE_ACCEPT_MESSAGE,
			});
		}
		return await ctx.runMutation(internal.review.commitAcceptHunks, {
			...args,
			expectedOwnerHeadNodeId: prepared.ownerHeadNodeId,
			expectedBranchHeadNodeId: prepared.branchHeadNodeId,
			expectedOwnerUpdatedAt: prepared.ownerUpdatedAt,
			expectedMerged: prepared.merged,
		});
	},
});
