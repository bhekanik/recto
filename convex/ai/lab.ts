import type { GenericActionCtx } from "convex/server";
import { ConvexError, v } from "convex/values";
import type OpenAI from "openai";
import { proseOf, splitFrontmatter } from "../../lib/markdown/frontmatter";
import { parseMarkdown } from "../../lib/markdown/parse";
import { aiLanguageInstruction } from "../../lib/proofing/variety";
import { internal } from "../_generated/api";
import type { DataModel, Id } from "../_generated/dataModel";
import { action } from "../_generated/server";
import { resolveCredential } from "./credentials";
import {
	aiError,
	DRAFT_TOO_LONG,
	errorCode,
	isTextTooLong,
	PASSAGE_TOO_LONG,
} from "./errors";
import {
	AI_CHAT_MODEL,
	createProvider,
	flushProvider,
	nameRefusal,
	ProviderUsageSettlementError,
	parseProviderUsage,
	providerOutcomeIsUnknown,
	replyTokensFor,
} from "./provider";
import {
	MAX_AI_TEXT_BYTES,
	requestHash,
	requireActionUserId,
	sha256,
	utf8Length,
	validateRequestIdentity,
	verifySource,
} from "./request";

type ActionCtx = GenericActionCtx<DataModel>;
const MAX_PLATFORM_BYTES = 64;
const MAX_LAB_TOKENS = 4_096;

/** Approximate reductions the trim pass is asked for; a request, not a quota. */
export const TRIM_TARGETS = [10, 20, 30, 50] as const;
export type TrimTarget = (typeof TRIM_TARGETS)[number];

export type LabCut = { from: number; to: number; reason: string };
export type LabResult = {
	runId: Id<"aiRuns">;
	cuts: LabCut[];
	/** Proposals the server could not place exactly once in the source. */
	dropped: number;
};

function withPieceLanguage(prompt: string, source: string): string {
	const note = aiLanguageInstruction(splitFrontmatter(source).meta.lang);
	return note ? `${prompt}\n${note}` : prompt;
}

type ProposedCut = { text?: unknown; before?: unknown; reason?: unknown };

const SYSTEM_PROMPT = `You are a careful editor trimming a writer's draft in a Markdown writing app.
Propose deletions only. Never rewrite, add, reorder or replace words: every cut must be text copied exactly from the draft, which the writer will see faded in place.
Cut what contributes least: repetition, throat-clearing, unnecessary explanation, hedges and filler, asides that do not earn their place. Keep facts, quotations, citations, names, numbers, personal experience and the writer's voice, including useful roughness and British spelling.
The target reduction is approximate. Stop early rather than cut meaning, and never cut Markdown syntax on its own (headings markers, link targets, list markers).
Prefer whole sentences or clauses where they can go; otherwise phrases or single words. Do not propose overlapping cuts.
Reply with JSON only: {"cuts":[{"text":"exact text to delete","before":"up to six words immediately before it in the draft","reason":"why it can go, in a few words"}]}`;

/**
 * Turn proposed cuts into exact ranges of `source`. A cut is placed only where
 * its text, or its preceding words plus its text, occurs exactly once; a guess
 * would delete the wrong words. Cuts in frontmatter or overlapping an earlier
 * cut are dropped too.
 */
export function locateCuts(
	source: string,
	proposed: readonly ProposedCut[],
): { cuts: LabCut[]; dropped: number } {
	const { placed, dropped } = place(source, proposed);
	return { cuts: placed.map(({ cut }) => cut), dropped };
}

const proseStart = (source: string) =>
	proseOf(parseMarkdown(source), source).children[0]?.position?.start.offset ??
	source.length;

function place<T extends ProposedCut>(
	source: string,
	proposed: readonly T[],
): { placed: { cut: LabCut; item: T }[]; dropped: number } {
	const frontmatterEnd = proseStart(source);
	const placed: { cut: LabCut; item: T }[] = [];
	let dropped = 0;
	for (const item of proposed) {
		const text = typeof item.text === "string" ? item.text : "";
		const before = typeof item.before === "string" ? item.before : "";
		const reason =
			typeof item.reason === "string" ? item.reason.trim().slice(0, 200) : "";
		const from = uniqueIndex(source, text, before);
		if (
			text.trim().length === 0 ||
			from === null ||
			from < frontmatterEnd ||
			placed.some(({ cut }) => from < cut.to && cut.from < from + text.length)
		) {
			dropped += 1;
			continue;
		}
		placed.push({ cut: { from, to: from + text.length, reason }, item });
	}
	placed.sort((a, b) => a.cut.from - b.cut.from);
	return { placed, dropped };
}

function occurrences(source: string, text: string): number[] {
	const found: number[] = [];
	if (text.length === 0) return found;
	let index = source.indexOf(text);
	while (index !== -1) {
		found.push(index);
		index = source.indexOf(text, index + 1);
	}
	return found;
}

function uniqueIndex(
	source: string,
	text: string,
	before: string,
): number | null {
	const [only, second] = occurrences(source, text);
	if (only !== undefined && second === undefined) return only;
	if (before.length === 0) return null;
	for (const separator of ["", " "]) {
		const [anchored, again] = occurrences(source, before + separator + text);
		if (anchored !== undefined && again === undefined)
			return anchored + before.length + separator.length;
	}
	return null;
}

/** The JSON object in a reply, tolerating a fenced block around it. */
export function parseCuts(reply: string): ProposedCut[] {
	const start = reply.indexOf("{");
	const end = reply.lastIndexOf("}");
	if (start === -1 || end <= start)
		throw new Error("The model did not return JSON");
	const parsed: unknown = JSON.parse(reply.slice(start, end + 1));
	const cuts = (parsed as { cuts?: unknown }).cuts;
	if (!Array.isArray(cuts)) throw new Error("The model's reply had no cuts");
	return cuts.filter(
		(cut): cut is ProposedCut => typeof cut === "object" && cut !== null,
	);
}

type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;

/** What every Lab request carries: who, which draft, and how to trace it. */
const baseArgs = {
	requestId: v.string(),
	documentId: v.id("documents"),
	sourceNodeId: v.string(),
	sourceHash: v.string(),
	shown: v.optional(v.string()),
	platform: v.string(),
	traceContent: v.boolean(),
};

type BaseInput = {
	requestId: string;
	documentId: Id<"documents">;
	sourceNodeId: string;
	sourceHash: string;
	shown?: string;
	platform: string;
	traceContent: boolean;
};

/** One Lab pass: how its request is identified, what it asks, how it reads the reply. */
type LabPass<T extends object> = {
	name: string;
	identity: Record<string, string>;
	/** Refuses a request that does not fit the draft, before any run is reserved. */
	check?: (source: string) => void;
	messages: (source: string) => Message[];
	maxTokens: number;
	tooLong?: string;
	extra?: {
		reasoning: { enabled: boolean };
		response_format: { type: "json_object" };
	};
	readings?: number;
	parse: (replies: string[], source: string, stored: string) => T;
};

const DIRECT_JSON: LabPass<object>["extra"] = {
	reasoning: { enabled: false },
	response_format: { type: "json_object" },
};

function validateBase(input: BaseInput): void {
	validateRequestIdentity(input.requestId);
	if (
		input.sourceNodeId.trim().length === 0 ||
		input.sourceHash.length !== 64 ||
		input.platform.trim().length === 0 ||
		utf8Length(input.platform) > MAX_PLATFORM_BYTES
	)
		aiError("invalid_argument", "Invalid Lab request.");
	if (input.shown !== undefined && utf8Length(input.shown) > MAX_AI_TEXT_BYTES)
		aiError("ai_text_too_long", "This draft is too long for Assist.");
}

function replay<T extends object>(run: {
	_id: Id<"aiRuns">;
	status: string;
	output?: string;
	applicable?: boolean;
}): ({ runId: Id<"aiRuns"> } & T) | null {
	if (
		run.status === "succeeded" &&
		run.applicable === true &&
		run.output !== undefined
	) {
		return { runId: run._id, ...(JSON.parse(run.output) as T) };
	}
	if (run.status === "provider_started" || run.status === "outcome_unknown") {
		aiError(
			"request_outcome_unknown",
			"The provider may have processed this request. Do not retry it with the same id.",
		);
	}
	if (run.status === "reserved")
		aiError("request_in_progress", "This AI request is already in progress.");
	return null;
}

class CallRefused extends ConvexError<{ code: string; message: string }> {}

type Settled<T> = { reads: [T, ...T[]]; stopped?: Error };

export async function readAll<T>(
	count: number,
	read: (index: number) => Promise<T>,
): Promise<Settled<T>> {
	const outcomes = await Promise.allSettled(
		Array.from({ length: count }, (_, index) => read(index)),
	);
	const errors = outcomes.flatMap((outcome) =>
		outcome.status === "rejected" ? [outcome.reason as Error] : [],
	);
	const [first, ...rest] = outcomes.flatMap((outcome) =>
		outcome.status === "fulfilled" ? [outcome.value] : [],
	);
	const stopped =
		errors.find(
			(error) => error instanceof ConvexError && !isTextTooLong(error),
		) ?? errors.find((error) => error instanceof ProviderUsageSettlementError);
	if (first === undefined)
		throw stopped ?? errors.find(providerOutcomeIsUnknown) ?? errors[0];
	return { reads: [first, ...rest], ...(stopped ? { stopped } : {}) };
}

/**
 * The transform's lifecycle for a Lab pass: a reserved run per request id,
 * source verification against the stored head, the writer's or the house key,
 * a retry-safe boundary before inference, usage settled, and success only
 * while the document is still the one it read. The parsed result is the run's
 * output, so a retry with the same id replays it.
 */
async function runPass<T extends object>(
	ctx: ActionCtx,
	input: BaseInput,
	pass: LabPass<T>,
): Promise<{ runId: Id<"aiRuns"> } & T> {
	const userId = await requireActionUserId(ctx);
	const sourceMarkdown = await verifySource(ctx, { ...input, userId });
	const shown = input.shown ?? sourceMarkdown;
	pass.check?.(shown);
	const hash = await requestHash({
		kind: "lab",
		pass: pass.name,
		documentId: input.documentId,
		sourceNodeId: input.sourceNodeId,
		sourceHash: input.sourceHash,
		...(input.shown === undefined
			? {}
			: { shownHash: await sha256(input.shown) }),
		...pass.identity,
	});
	const begun = await ctx.runMutation(internal.ai.runs.begin, {
		userId,
		requestId: input.requestId,
		kind: "lab",
		documentId: input.documentId,
		sourceNodeId: input.sourceNodeId,
		sourceHash: input.sourceHash,
		expectedSourceMarkdown: sourceMarkdown,
		requestHash: hash,
		model: AI_CHAT_MODEL,
		calls: pass.readings ?? 1,
	});
	if (begun.replay) {
		const result = replay<T>(begun.run);
		if (result) return result;
		aiError("request_conflict", "This AI request id cannot be reused.");
	}
	const runId = begun.run._id;
	let provider: Awaited<ReturnType<typeof createProvider>>;
	try {
		const credential = await resolveCredential(ctx, userId);
		provider = await createProvider({
			apiKey: credential.apiKey,
			userId,
			kind: "lab",
			keySource: credential.source,
			documentId: input.documentId,
			platform: input.platform,
			traceContent: input.traceContent,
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
		if (!started.started)
			aiError("request_conflict", "The AI request was superseded.");
	} catch (error) {
		await ctx.runMutation(internal.ai.runs.finishError, {
			runId,
			userId,
			errorCode: errorCode(
				error instanceof Error ? error : new Error("AI setup failed"),
			),
			outcomeUnknown: false,
		});
		throw error;
	}
	let unsettled = false;
	try {
		const { client, langsmithRunId } = provider;
		const send = async (callIndex: number) => {
			const next = await ctx.runMutation(internal.ai.runs.authorizeNextCall, {
				runId,
				userId,
				expectedSourceMarkdown: sourceMarkdown,
				othersInFlight: true,
			});
			if (!next.authorized)
				throw new CallRefused({ code: next.code, message: next.message });
			const startedAt = Date.now();
			const completion = await client.chat.completions.create(
				{
					model: AI_CHAT_MODEL,
					max_tokens: pass.maxTokens,
					...pass.extra,
					messages: pass.messages(shown),
				},
				{ langsmithExtra: { metadata: { traceContent: input.traceContent } } },
			);
			const usage: OpenAI.CompletionUsage | undefined = completion.usage;
			const metrics = {
				...parseProviderUsage(usage),
				latencyMs: Date.now() - startedAt,
				langsmithRunId,
			};
			const settled = await ctx
				.runMutation(internal.ai.runs.recordUsage, {
					runId,
					userId,
					callIndex,
					usage: metrics,
				})
				.catch(() => ({ recorded: false }));
			if (!settled.recorded) throw new ProviderUsageSettlementError();
			const choice = completion.choices[0];
			const finishReason: string | null | undefined = choice?.finish_reason;
			if (finishReason === "error")
				throw new Error("The provider stopped before the reply was complete.");
			if (finishReason === "length")
				aiError("ai_text_too_long", pass.tooLong ?? DRAFT_TOO_LONG);
			return { reply: choice?.message.content ?? "", metrics };
		};
		const read = async (callIndex: number) => {
			try {
				return await send(callIndex);
			} catch (error) {
				if (
					error instanceof Error &&
					!(error instanceof CallRefused) &&
					providerOutcomeIsUnknown(error)
				)
					unsettled = true;
				throw error;
			}
		};
		const { reads, stopped } = await readAll(pass.readings ?? 1, read);
		if (stopped) throw stopped;
		const metrics = reads[0].metrics;
		const result = pass.parse(
			reads.map(({ reply }) => reply),
			shown,
			sourceMarkdown,
		);
		const recorded = await ctx.runMutation(internal.ai.runs.succeed, {
			runId,
			userId,
			output: JSON.stringify(result),
			expectedSourceMarkdown: sourceMarkdown,
			usage: metrics,
		});
		if (!recorded.applicable) {
			aiError(
				"document_changed",
				"The provider completed, but the document changed before the result could be shown.",
			);
		}
		return { runId, ...result };
	} catch (error) {
		const failure =
			error instanceof Error ? error : new Error("AI provider failed");
		const reported = nameRefusal(failure, provider.keySource);
		const refused = failure instanceof CallRefused || isTextTooLong(failure);
		await ctx.runMutation(internal.ai.runs.finishError, {
			runId,
			userId,
			errorCode: errorCode(reported),
			outcomeUnknown: refused ? unsettled : providerOutcomeIsUnknown(failure),
			refused,
		});
		throw reported;
	} finally {
		await flushProvider(provider);
	}
}

/**
 * The Lab's trim pass: exact, reasoned cuts for the draft at `sourceNodeId`,
 * proposed and never applied here.
 */
export const run = action({
	args: { ...baseArgs, target: v.number() },
	handler: async (ctx, input): Promise<LabResult> => {
		validateBase(input);
		if (!TRIM_TARGETS.includes(input.target as TrimTarget))
			aiError("invalid_argument", "Invalid Lab request.");
		return await runPass(ctx, input, {
			name: "trim",
			identity: { target: String(input.target) },
			maxTokens: MAX_LAB_TOKENS,
			messages: (source) => [
				{ role: "system", content: withPieceLanguage(SYSTEM_PROMPT, source) },
				{
					role: "user",
					content: `Target: about ${input.target}% shorter.\n\nDraft:\n${source}`,
				},
			],
			parse: ([reply = ""], source) => locateCuts(source, parseCuts(reply)),
		});
	},
});

// MARK: - Alternatives

export const ALTERNATIVE_SCOPES = ["word", "sentence", "paragraph"] as const;
export type AlternativeScope = (typeof ALTERNATIVE_SCOPES)[number];
const MAX_ALTERNATIVES = 5;
const MAX_ALTERNATIVE_LENGTH: Record<AlternativeScope, number> = {
	word: 60,
	sentence: 800,
	paragraph: 6_000,
};

const ALTERNATIVES_PROMPT = `You suggest other wordings for one passage of a writer's draft in a Markdown writing app.
The writer compares your wordings in place against their own, so each must fit the surrounding text exactly where the passage stands: same grammatical role, same scope (a word stays a word or short phrase; a sentence stays a sentence; a paragraph stays a paragraph), and the same meaning.
Keep the writer's voice and spelling conventions. Do not invent facts, names or numbers. Do not bring in a metaphor the passage does not already use. Do not repeat the passage itself.
Reply with JSON only: {"alternatives":["wording one","wording two"]}, at most five, best first.`;

/** Wordings the writer can compare in place: trimmed, distinct, the right size. */
export function parseAlternatives(
	reply: string,
	passage: string,
	scope: AlternativeScope,
): { alternatives: string[] } {
	const start = reply.indexOf("{");
	const end = reply.lastIndexOf("}");
	if (start === -1 || end <= start)
		throw new Error("The model did not return JSON");
	const listed = (
		JSON.parse(reply.slice(start, end + 1)) as { alternatives?: unknown }
	).alternatives;
	if (!Array.isArray(listed))
		throw new Error("The model's reply had no alternatives");
	const seen = new Set([passage]);
	const alternatives: string[] = [];
	for (const item of listed) {
		if (typeof item !== "string") continue;
		const wording = item.trim();
		if (
			wording.length === 0 ||
			wording.length > MAX_ALTERNATIVE_LENGTH[scope] ||
			(scope !== "paragraph" && wording.includes("\n")) ||
			seen.has(wording)
		)
			continue;
		seen.add(wording);
		alternatives.push(wording);
		if (alternatives.length === MAX_ALTERNATIVES) break;
	}
	return { alternatives };
}

/**
 * Other wordings for the passage at `passageFrom`, which must hold `passage`
 * exactly in the draft the server has, so suggestions are always for the
 * words the writer chose.
 */
export const alternatives = action({
	args: {
		...baseArgs,
		passage: v.string(),
		passageFrom: v.number(),
		scope: v.string(),
	},
	handler: async (
		ctx,
		input,
	): Promise<{ runId: Id<"aiRuns">; alternatives: string[] }> => {
		validateBase(input);
		const scope = input.scope as AlternativeScope;
		if (
			!ALTERNATIVE_SCOPES.includes(scope) ||
			input.passage.trim().length === 0 ||
			!Number.isSafeInteger(input.passageFrom) ||
			input.passageFrom < 0
		)
			aiError("invalid_argument", "Invalid alternatives request.");
		const maxTokens = replyTokensFor(
			utf8Length(input.passage) * MAX_ALTERNATIVES,
		);
		if (
			maxTokens === null ||
			input.passage.length > MAX_ALTERNATIVE_LENGTH[scope]
		)
			aiError("ai_text_too_long", PASSAGE_TOO_LONG);
		return await runPass(ctx, input, {
			name: "alternatives",
			identity: {
				scope,
				passage: input.passage,
				passageFrom: String(input.passageFrom),
			},
			maxTokens,
			tooLong: PASSAGE_TOO_LONG,
			check: (source) => {
				const end = input.passageFrom + input.passage.length;
				if (source.slice(input.passageFrom, end) !== input.passage)
					aiError("document_changed", "The passage is no longer where it was.");
			},
			messages: (source) => {
				const end = input.passageFrom + input.passage.length;
				return [
					{
						role: "system",
						content: withPieceLanguage(ALTERNATIVES_PROMPT, source),
					},
					{
						role: "user",
						content: `Draft, with the passage between ⟦ and ⟧:\n${source.slice(0, input.passageFrom)}⟦${input.passage}⟧${source.slice(end)}\n\nScope: ${scope}\nPassage: ${input.passage}`,
					},
				];
			},
			parse: ([reply = ""]) => parseAlternatives(reply, input.passage, scope),
		});
	},
});

// MARK: - Rewrites

const MAX_REWRITES = 3;
const MAX_REWRITE_PASSAGE = 2_000;
const MAX_REWRITE_PROBLEM = 1_000;

const REWRITE_PROMPT = `You rewrite one passage of a writer's draft in a Markdown writing app. A writing check marked a problem in it, and the writer wants to see how to fix it.
Give up to three rewrites of the whole passage, best first. Each one must remove the problem you are given, not only move it. Make them different from each other: change as little as you can in the first, and be freer in the others.
Each rewrite takes the place of the passage exactly, so it must follow from the sentence before and lead to the sentence after. Keep the meaning, the writer's voice and their spelling conventions. Prefer plain, short words. A hard sentence may become two or three sentences. Do not add facts, names, numbers or a metaphor that the passage does not have. Do not add a dash, or a contrast such as "not this, but that", that the passage does not have. Keep its Markdown: links, emphasis, code, comments and footnote marks.
Reply with JSON only: {"alternatives":["rewrite one","rewrite two"]}`;

const SENTENCE_BREAK = /[.!?…]["')\]]*(?:\s+|$)/g;
const BLOCK_START =
	/(?:^|\n)[ \t]*(?:>[ \t]*|(?:[-+*]|\d+[.)]|#{1,6}|\[[ xX]\])[ \t]+)+/g;
const BLOCK_END = /\n[ \t]*\n|(?<!\\)\|/g;
const NEIGHBOUR_LENGTH = 4_000;
const LETTER = /[\p{L}\p{N}]/u;
const NOT_WORDS =
	/<[^>]*>|!\[[^\]]*\](?:\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\])?|\[\^[^\]]+\]|\]\((?:[^()]|\([^()]*\))*\)|\]\[[^\]]*\]/g;

function plainOf(text: string): string {
	return text
		.replace(/<!--[\s\S]*?-->|\[\^[^\]\s]+\]|[*_~`\\]/g, "")
		.replace(/[‘’]/g, "'")
		.replace(/[“”]/g, '"')
		.replace(/\s+/g, " ")
		.trim();
}

function linesOf(source: string): string {
	return source
		.replace(BLOCK_START, "\u2029")
		.replace(BLOCK_END, "\u2029")
		.split("\u2029")
		.map(plainOf)
		.filter((line) => LETTER.test(line))
		.join("\n");
}

function startsIn(plain: string): number[] {
	const ends = plain.matchAll(SENTENCE_BREAK);
	return [0, ...[...ends].map(({ 0: end, index }) => index + end.length)];
}

function neighboursOf(source: string, from: number, to: number) {
	const previous = linesOf(
		source.slice(Math.max(0, from - NEIGHBOUR_LENGTH), from),
	);
	const next = linesOf(source.slice(to, to + NEIGHBOUR_LENGTH));
	const [before, after] = [previous, next].map((text) =>
		text.replaceAll("\n", " "),
	) as [string, string];
	const isPrevious = (plain: string) => {
		const rest = previous.slice(0, previous.length - plain.length);
		return (
			before.endsWith(plain) &&
			(/(?:^|\n)$/.test(rest) || startsIn(rest).at(-1) === rest.length)
		);
	};
	const isNext = (plain: string) =>
		after.startsWith(plain) &&
		(/^(?:$|\n)/.test(next.slice(plain.length)) ||
			(/[.!?…]["')\]]*$/.test(plain) &&
				/^ [^\p{Ll}]/u.test(next.slice(plain.length))));
	return (text: string) => {
		const plain = plainOf(text);
		const starts = startsIn(plain).filter((at) => at < plain.length);
		return (
			starts.some((at) => isNext(plain.slice(at))) ||
			[...starts.slice(1), plain.length].some((at) =>
				isPrevious(plain.slice(0, at).trimEnd()),
			)
		);
	};
}

function hasWords(text: string): boolean {
	return LETTER.test(text.replace(NOT_WORDS, ""));
}

export function parseRewrites(
	reply: string,
	passage: string,
	source: string,
	passageFrom: number,
): { rewrites: string[] } {
	const curly = source.includes("’") && !/\p{L}'\p{L}/u.test(source);
	const { alternatives } = parseAlternatives(reply, passage, "paragraph");
	const hasNeighbour = neighboursOf(
		source,
		passageFrom,
		passageFrom + passage.length,
	);
	const rewrites = alternatives
		.map((text) => text.replace(/\s*\n\s*/g, " "))
		.map((text) => (curly ? text.replace(/(?<=\p{L})'(?=\p{L})/gu, "’") : text))
		.filter(
			(text) => hasWords(text) && text !== passage && !hasNeighbour(text),
		);
	return { rewrites: [...new Set(rewrites)].slice(0, MAX_REWRITES) };
}

export const rewrite = action({
	args: {
		...baseArgs,
		passage: v.string(),
		passageFrom: v.number(),
		problem: v.string(),
	},
	handler: async (
		ctx,
		input,
	): Promise<{ runId: Id<"aiRuns">; rewrites: string[] }> => {
		validateBase(input);
		const { passage, passageFrom, problem } = input;
		if (
			passage.trim().length === 0 ||
			passage.length > MAX_REWRITE_PASSAGE ||
			problem.trim().length === 0 ||
			problem.length > MAX_REWRITE_PROBLEM ||
			!Number.isSafeInteger(passageFrom) ||
			passageFrom < 0
		)
			aiError("invalid_argument", "This passage is too long to rewrite.");
		const passageTo = passageFrom + passage.length;
		return await runPass(ctx, input, {
			name: "rewrite",
			identity: { passage, passageFrom: String(passageFrom), problem },
			maxTokens: 2_048,
			extra: DIRECT_JSON,
			check: (source) => {
				if (source.slice(passageFrom, passageTo) !== passage)
					aiError("document_changed", "The passage is no longer where it was.");
			},
			messages: (source) => [
				{ role: "system", content: withPieceLanguage(REWRITE_PROMPT, source) },
				{
					role: "user",
					content: `Passage to rewrite:\n${passage}\n\nProblem: ${problem}\n\nDraft that the rewrite goes into, with ⟦…⟧ in its place:\n${source.slice(0, passageFrom)}⟦…⟧${source.slice(passageTo)}`,
				},
			],
			parse: ([reply = ""], source) =>
				parseRewrites(reply, passage, source, passageFrom),
		});
	},
});

// MARK: - Review passes

export const REVIEW_PASSES = [
	"opening",
	"clarity",
	"voice",
	"proofread",
	"tone",
	"metaphors",
] as const;
export type ReviewPass = (typeof REVIEW_PASSES)[number];

export type LabFinding = {
	from: number;
	to: number;
	reason: string;
	/** A restrained rewrite of just this passage, when one exists without new facts. */
	suggestion?: string;
	group?: number;
	worn?: boolean;
	feeling?: string;
	real?: string;
	doubt?: string;
};

export type ReviewResult = {
	assessment: string;
	findings: LabFinding[];
	/** Candidate openings, each a replacement for `opening`. */
	openings: string[];
	opening?: { from: number; to: number };
	dropped: number;
};

const MAX_FINDINGS: Record<ReviewPass, number> = {
	opening: 8,
	clarity: 8,
	voice: 8,
	proofread: 25,
	tone: 8,
	metaphors: 60,
};
const MAX_SUGGESTION_LENGTH = 2_000;
const MAX_REVIEW_TOKENS: Partial<Record<ReviewPass, number>> = {
	metaphors: 24_576,
};

const METAPHOR_READINGS = 3;
const MAX_METAPHORS_PER_GROUP = 20;
const MAX_RUN_BYTES = 1_030_000;
const MAX_METAPHOR_BYTES = 256_000;
const REVIEW_SHARED = `You are an editor reviewing a writer's draft in a Markdown writing app. The writer decides; you point and explain.
Keep facts, quotations, citations, names, numbers, personal experience and the writer's voice, including useful roughness and British spelling where the draft uses it. Never invent material, and never suggest a metaphor the writer did not use: say the thing plainly instead. When a fix needs something only the writer knows, say so as a question in the reason and leave the suggestion out.
Quote passages exactly as they appear in the draft. Read patterns in context; a pattern is a hypothesis, not a rule. Stop when the useful points are made.`;

const REVIEW_PROMPTS: Record<ReviewPass, string> = {
	opening: `${REVIEW_SHARED} At most eight findings.
Assess the opening (the first paragraph after any title) against the whole draft: does it say what the piece is about, earn the reader's attention and promise what follows delivers? Write the assessment in two to four plain sentences.
Propose up to three alternative openings, each a full replacement for that first paragraph, built only from material already in the draft. If the draft lacks what a better opening needs, ask for it in the assessment instead of inventing it.
Reply with JSON only: {"assessment":"…","openings":["…"],"findings":[{"text":"exact passage","before":"up to six words before it","reason":"the concrete problem","suggestion":"optional restrained rewrite of just this passage"}]}`,
	clarity: `${REVIEW_SHARED} At most eight findings.
Find passages a careful reader would stumble over: ambiguous references, convoluted or overloaded sentences, missing steps in an argument, undefined terms. For each, name the concrete difficulty in the reason, and suggest a restrained rewrite of just that passage that keeps its meaning, unless fixing it needs information only the writer has.
Reply with JSON only: {"assessment":"one or two sentences on the draft's clarity overall","findings":[{"text":"exact passage","before":"up to six words before it","reason":"…","suggestion":"…"}]}`,
	voice: `${REVIEW_SHARED} At most eight findings.
Find words and phrasing that do not fit the draft's own voice: sudden formality or jargon, clichés, hedges and filler, phrasing that sounds generated rather than written. Judge against how the rest of the draft sounds, not a style guide. For each, give a restrained alternative for just that passage in the writer's register.
Reply with JSON only: {"assessment":"one or two sentences on the draft's voice overall","findings":[{"text":"exact passage","before":"up to six words before it","reason":"…","suggestion":"…"}]}`,
	proofread: `${REVIEW_SHARED} At most twenty-five findings, the clearest errors first.
Proofread the draft. Find definite errors only: spelling, wrong or missing words, verb tense and agreement, pronoun case, articles, prepositions, punctuation, broken or run-on sentences, and spelling or capitalisation that is not consistent through the draft. Leave correct sentences alone, and leave deliberate style, dialect and fragments alone. For each error, quote the smallest passage that shows it, name the error in the reason in a few plain words, and give the corrected passage as the suggestion.
Reply with JSON only: {"assessment":"one sentence on how clean the draft is","findings":[{"text":"exact passage","before":"up to six words before it","reason":"…","suggestion":"…"}]}`,
	tone: `${REVIEW_SHARED} At most eight findings.
Describe how the draft sounds to a reader who does not know the writer: name two or three qualities, such as confident, friendly, formal, defensive or uncertain, and say what in the wording gives that impression. Then find passages whose tone works against the rest: harsher, vaguer, more apologetic or more formal than what surrounds them. For each, say how it comes across and give a restrained alternative for just that passage.
Reply with JSON only: {"assessment":"two or three sentences on how the draft sounds","findings":[{"text":"exact passage","before":"up to six words before it","reason":"…","suggestion":"…"}]}`,
	metaphors: `You help a writer check the figurative language in a draft in a Markdown writing app. The writer reads fast, misses metaphors, and wants to stop at each one and judge it. Find them all, then test each one with the questions below. The writer judges; you give reasons the writer can check.
Go through the draft sentence by sentence, in order. For each sentence:
1. Decide what the sentence is about and what feeling it carries, such as grim, warm, urgent, playful or neutral. Judge the sentence as a whole, in its context.
2. Mark every word or phrase that describes one thing as if it were another: metaphors, similes, personification, idioms, and single verbs, nouns, adjectives and prepositions with a physical sense that is not meant literally ("undergird", "unpack", "buckets", "gap", "surface").
3. Mark every word whose own feeling does not fit the feeling from step 1, even if it is not a metaphor. The word is not wrong in itself; it is wrong in this sentence. A deliberate contrast, such as irony, still gets a mark, and you say that it looks deliberate.
Do not mark literal uses that fit, names, quotations from other people, code or link addresses. When unsure, mark it. Mark the smallest phrase that carries the picture or the feeling, copied exactly from the draft, never a whole sentence.
Put marks in one group when a reader meets them together: all those in one sentence, and those in the next sentence when they describe the same thing. A mark on its own is a group of one.
"worn" is true when the phrase is so common that most readers no longer see a picture ("grasp an idea", "a deadline looms") and its feeling fits. Worn metaphors still go in: several close together can clash. For a group of one worn metaphor, leave every answer below empty.
For every other group, answer these in order, each in one plain sentence under 180 characters, with everyday words and no new metaphor:
"feeling": the feeling of the sentence, then the feeling of any marked word that does not share it. Example, for "The attack was nestled amid a year of war": "The sentence is grim and violent; nestled is cosy and safe."
"picture": what would physically happen if every phrase in the group were literally true at once. The writer reads this before judging, so describe it without praise, criticism or a hint. Example, for "two overarching pillars that undergird the argument": "Two pillars arch over the argument and, at the same time, hold it up from below."
"real": treat the picture as a scene in a film. That the subject is an idea or a piece of software does not matter: ignore it. Ask whether one real scene could hold every action and object in the picture, doing to each other what the words say, for a reason a person would have. Start with "Yes" or "No"; if no, name the two things that cannot go together or the action nobody does. Examples: for the pillars, "No: one pillar cannot be above a thing and below it at once"; for "a window into her past", "Yes: people look through windows to see what is on the other side."
"doubt": your conclusion from those answers. An impossible picture is not a fault by itself: "time flies" is impossible and still helps. But when "real" is no because the parts cannot go together or nobody does that action, the reader usually cannot see the picture, so give a doubt unless the oddness is clearly the point. Worn phrases are not excused when they meet. Irony that clearly works is not a fault. Saying that an idea or a tool acts like a person ("the design forces us", "the data tells us") is ordinary English and not a fault by itself, and neither is one physical verb used with an idea. Give a doubt only when the parts of the picture work against each other, the likeness misleads or tells the reader nothing about the point, or a feeling does not fit. Say which one, and why. Leave it empty when the picture helps the reader. Do not look for a fault to please the writer, and do not offer a rewrite.
"holds": false when the parts of the picture clash, the likeness misleads, or a feeling does not fit. True when the picture works, or when your only point is that a phrase is common, ordinary or mild.
At most sixty groups. Inside JSON strings, escape double quotes. Reply with JSON only: {"groups":[{"metaphors":[{"text":"exact phrase","before":"up to six words immediately before it in the draft","worn":false}],"feeling":"…","picture":"…","real":"…","doubt":"…","holds":true}]}`,
};

/** The first paragraph after frontmatter, title headings and rules: what an opening replaces. */
export function openingRange(
	source: string,
): { from: number; to: number } | undefined {
	let index = proseStart(source);
	if (source[index] === "\uFEFF") index += 1;
	const lines = source.slice(index).split("\n");
	for (const line of lines) {
		if (line.trim().length === 0 || /^(#{1,6}\s|---\s*$)/.test(line)) {
			index += line.length + 1;
			continue;
		}
		const length = source.slice(index).search(/\r?\n\r?\n/);
		const to = length === -1 ? source.length : index + length;
		return { from: index, to: source.slice(0, to).trimEnd().length };
	}
	return undefined;
}

type ProposedMetaphor = ProposedCut & {
	reason: string;
	group: number;
	worn: boolean;
	answers: Pick<LabFinding, "feeling" | "real" | "doubt">;
};

function answer(name: "feeling" | "real" | "doubt", value: unknown) {
	const text = typeof value === "string" ? value.trim().slice(0, 400) : "";
	return text ? { [name]: text } : {};
}

function metaphorGroups(reply: string): { groups: unknown[]; broken: number } {
	const start = reply.indexOf("{");
	const end = reply.lastIndexOf("}");
	if (start === -1 || end <= start)
		throw new Error("The model did not return JSON");
	const body = reply.slice(start, end + 1);
	try {
		const { groups } = JSON.parse(body) as { groups?: unknown };
		if (Array.isArray(groups)) return { groups, broken: 0 };
	} catch {
		const entries = body.split(/(?=\{\s*"metaphors")/).slice(1);
		const groups = entries.flatMap(readEntry);
		if (groups.length > 0)
			return { groups, broken: entries.length - groups.length };
	}
	throw new Error("The model's reply had no metaphors");
}

function readEntry(entry: string): unknown[] {
	let end = entry.lastIndexOf("}");
	for (let tries = 0; end > 0 && tries < 3; tries++) {
		try {
			return [JSON.parse(entry.slice(0, end + 1))];
		} catch {
			end = entry.lastIndexOf("}", end - 1);
		}
	}
	return [];
}

function comparable(text: string): string {
	const plain = text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
	const lower = plain.toLowerCase();
	return lower.length === plain.length ? lower : plain;
}

function findPhrase(
	source: string,
	item: ProposedMetaphor,
	after: number,
	taken: readonly { from: number; to: number }[],
): { from: number; to: number } | null {
	const text = comparable(
		typeof item.text === "string" ? item.text : "",
	).trim();
	const before = comparable(
		typeof item.before === "string" ? item.before : "",
	).trim();
	const isLetter = (char: string | undefined) =>
		char !== undefined && /[\p{L}\p{N}]/u.test(char);
	const whole = occurrences(source, text).filter(
		(from) =>
			!taken.some(
				(other) => from < other.to && other.from < from + text.length,
			) &&
			!(isLetter(text[0]) && isLetter(source[from - 1])) &&
			!(isLetter(text.at(-1)) && isLetter(source[from + text.length])),
	);
	const anchored = before
		? whole.filter((from) => source.slice(0, from).trimEnd().endsWith(before))
		: [];
	const choices = anchored.length > 0 ? anchored : whole;
	const from = choices.find((at) => at >= after) ?? choices[0];
	return from === undefined ? null : { from, to: from + text.length };
}

function placeMetaphors(source: string, proposed: readonly ProposedMetaphor[]) {
	const text = comparable(source);
	const bodyStart = proseStart(source);
	const placed: { from: number; to: number; item: ProposedMetaphor }[] = [];
	let after = bodyStart;
	for (const item of proposed) {
		const range = findPhrase(text, item, after, placed);
		if (!range || range.from < bodyStart) continue;
		placed.push({ ...range, item });
		after = range.to;
	}
	placed.sort((a, b) => a.from - b.from);
	return { placed, dropped: proposed.length - placed.length };
}

function parseReading(reply: string, source: string): ReviewResult {
	const { groups, broken } = metaphorGroups(reply);
	const proposed: ProposedMetaphor[] = [];
	let beyond = broken;
	groups.forEach((entry, index) => {
		const { metaphors, feeling, picture, real, doubt, holds } = (entry ??
			{}) as {
			metaphors?: unknown;
			feeling?: unknown;
			picture?: unknown;
			real?: unknown;
			doubt?: unknown;
			holds?: unknown;
		};
		if (!Array.isArray(metaphors)) return;
		if (index >= MAX_FINDINGS.metaphors) {
			beyond += metaphors.length;
			return;
		}
		beyond += Math.max(0, metaphors.length - MAX_METAPHORS_PER_GROUP);
		for (const metaphor of metaphors.slice(
			0,
			MAX_METAPHORS_PER_GROUP,
		) as unknown[]) {
			if (typeof metaphor !== "object" || metaphor === null) continue;
			const { text, before, worn } = metaphor as ProposedCut & {
				worn?: unknown;
			};
			proposed.push({
				text,
				before,
				reason: typeof picture === "string" ? picture.trim().slice(0, 300) : "",
				group: index,
				worn: worn === true,
				answers: {
					...answer("feeling", feeling),
					...answer("real", real),
					...answer("doubt", holds === true ? "" : doubt),
				},
			});
		}
	});
	const { placed, dropped } = placeMetaphors(source, proposed);
	const order = [...new Set(placed.map(({ item }) => item.group))];
	return {
		assessment: "",
		findings: placed.map(({ from, to, item }) => ({
			from,
			to,
			reason: item.reason,
			group: order.indexOf(item.group),
			worn: item.worn,
			...item.answers,
		})),
		openings: [],
		dropped: dropped + beyond,
	};
}

type Group = { findings: LabFinding[]; votes: LabFinding[] };

function groupsOf(reading: ReviewResult): LabFinding[][] {
	const groups = new Map<number, LabFinding[]>();
	for (const finding of reading.findings) {
		const group = finding.group ?? 0;
		groups.set(group, [...(groups.get(group) ?? []), finding]);
	}
	return [...groups.values()];
}

const overlaps = (a: LabFinding, b: LabFinding) =>
	a.from < b.to && b.from < a.to;

function mergeReadings(readings: readonly ReviewResult[]): Group[] {
	const merged: Group[] = [];
	for (const findings of readings.flatMap(groupsOf)) {
		const first = findings[0];
		if (!first) continue;
		const known = merged.flatMap((group) => group.findings);
		const fresh = findings.filter(
			(finding) => !known.some((other) => overlaps(finding, other)),
		);
		const home = merged.find((group) =>
			group.findings.some((other) =>
				findings.some((finding) => overlaps(finding, other)),
			),
		);
		if (home) {
			home.findings.push(...fresh);
			home.votes.push(first);
		} else merged.push({ findings: fresh, votes: [first] });
	}
	return merged;
}

function verdict({ findings, votes }: Group): Partial<LabFinding> {
	const judged = votes.filter((vote) => vote.feeling || vote.reason);
	const doubting = judged.filter((vote) => vote.doubt);
	const agreed = doubting.length * 2 > judged.length;
	const speaker =
		(agreed ? doubting[0] : judged.find((vote) => !vote.doubt)) ?? judged[0];
	if (!speaker) return {};
	const { reason, feeling, real, doubt } = speaker;
	return {
		reason,
		...(feeling ? { feeling } : {}),
		...(real ? { real } : {}),
		...(agreed && doubt ? { doubt } : {}),
		...(findings.length === 1 && votes.length > judged.length * 2
			? { worn: true }
			: {}),
	};
}

type SettledGroup = {
	findings: LabFinding[];
	answers: Partial<LabFinding>;
	votes: number;
};

function settle(group: Group, readings: number): SettledGroup[] {
	const answers = verdict(group);
	const votes = group.votes.length;
	if (readings < METAPHOR_READINGS || votes > 1 || answers.doubt)
		return [{ findings: group.findings, answers, votes }];
	return group.findings.map((finding) => ({
		findings: [finding],
		answers: { ...answers, worn: true },
		votes,
	}));
}

const isQuiet = ({ findings, answers }: SettledGroup) =>
	findings.length === 1 && (answers.worn ?? findings[0]?.worn) === true;

const startOf = ({ findings }: SettledGroup) =>
	Math.min(...findings.map((finding) => finding.from));

const endOf = ({ findings }: SettledGroup) =>
	Math.max(...findings.map((finding) => finding.to));

const SENTENCE_END = /[.!?…]["'”’)\]*_]*\s|\n/;

function shareSentence(a: SettledGroup, b: SettledGroup, source: string) {
	const [first, second] = startOf(a) <= startOf(b) ? [a, b] : [b, a];
	return !SENTENCE_END.test(source.slice(endOf(first), startOf(second)));
}

function joinSentences(
	groups: readonly SettledGroup[],
	source: string,
): SettledGroup[] {
	const stops: SettledGroup[] = [];
	const faint: SettledGroup[] = [];
	for (const group of groups.filter((group) => !isQuiet(group))) {
		const stop = stops.find((other) => shareSentence(other, group, source));
		if (!stop) {
			stops.push(group);
			continue;
		}
		stop.findings.push(...group.findings);
		const doubts = Number(!!group.answers.doubt) - Number(!!stop.answers.doubt);
		if (doubts > 0 || (doubts === 0 && group.votes > stop.votes)) {
			stop.answers = group.answers;
			stop.votes = group.votes;
		}
	}
	for (const group of groups.filter(isQuiet)) {
		const stop =
			group.votes > 1 &&
			stops.find((other) => shareSentence(other, group, source));
		if (stop) stop.findings.push(...group.findings);
		else faint.push(group);
	}
	return [...stops, ...faint].sort((a, b) => startOf(a) - startOf(b));
}

function withinStorage(findings: readonly LabFinding[], stored: string) {
	let room = Math.min(MAX_METAPHOR_BYTES, MAX_RUN_BYTES - utf8Length(stored));
	const end = findings.findIndex((finding) => {
		room -= utf8Length(JSON.stringify(finding)) + 1;
		return room < 0;
	});
	return end === -1 ? [...findings] : findings.slice(0, end);
}

export function parseMetaphors(
	replies: readonly string[],
	source: string,
	stored = source,
): ReviewResult {
	const readings: ReviewResult[] = [];
	let failure: unknown;
	for (const reply of replies) {
		try {
			readings.push(parseReading(reply, source));
		} catch (error) {
			failure = error;
		}
	}
	if (readings.length === 0) throw failure;
	const settled = mergeReadings(readings).flatMap((group) =>
		settle(group, readings.length),
	);
	const findings = joinSentences(settled, source).flatMap(
		({ findings, answers }, group) =>
			findings.map(({ from, to, reason, worn }) => ({
				from,
				to,
				reason,
				worn,
				...answers,
				group,
			})),
	);
	const kept = withinStorage(
		findings.sort((a, b) => a.from - b.from),
		stored,
	);
	return {
		assessment: "",
		findings: kept,
		openings: [],
		dropped:
			Math.min(...readings.map((reading) => reading.dropped)) +
			findings.length -
			kept.length,
	};
}

export function parseReview(
	reply: string,
	source: string,
	pass: ReviewPass,
): ReviewResult {
	const start = reply.indexOf("{");
	const end = reply.lastIndexOf("}");
	if (start === -1 || end <= start)
		throw new Error("The model did not return JSON");
	const parsed = JSON.parse(reply.slice(start, end + 1)) as {
		assessment?: unknown;
		findings?: unknown;
		openings?: unknown;
	};
	const proposed = Array.isArray(parsed.findings)
		? parsed.findings.filter(
				(item): item is ProposedCut & { suggestion?: unknown } =>
					typeof item === "object" && item !== null,
			)
		: [];
	const located = place(source, proposed.slice(0, MAX_FINDINGS[pass]));
	const findings: LabFinding[] = located.placed.map(({ cut, item }) => {
		const suggestion =
			typeof item.suggestion === "string" ? item.suggestion.trim() : "";
		return suggestion.length > 0 &&
			suggestion.length <= MAX_SUGGESTION_LENGTH &&
			suggestion !== source.slice(cut.from, cut.to)
			? { ...cut, suggestion }
			: cut;
	});
	const opening = pass === "opening" ? openingRange(source) : undefined;
	const openings =
		opening && Array.isArray(parsed.openings)
			? parseAlternatives(
					JSON.stringify({ alternatives: parsed.openings.slice(0, 3) }),
					source.slice(opening.from, opening.to),
					"paragraph",
				).alternatives
			: [];
	return {
		assessment:
			typeof parsed.assessment === "string"
				? parsed.assessment.trim().slice(0, 2_000)
				: "",
		findings,
		openings,
		...(opening ? { opening } : {}),
		dropped:
			located.dropped + Math.max(0, proposed.length - MAX_FINDINGS[pass]),
	};
}

/**
 * The Lab's editorial passes: an assessment and exact findings, each with an
 * optional restrained rewrite the writer compares as an alternative. Nothing
 * here edits the draft.
 */
export const review = action({
	args: { ...baseArgs, pass: v.string() },
	handler: async (
		ctx,
		input,
	): Promise<{ runId: Id<"aiRuns"> } & ReviewResult> => {
		validateBase(input);
		const pass = input.pass as ReviewPass;
		if (!REVIEW_PASSES.includes(pass))
			aiError("invalid_argument", "Invalid Lab review.");
		return await runPass(ctx, input, {
			name: pass,
			identity: {},
			maxTokens: MAX_REVIEW_TOKENS[pass] ?? MAX_LAB_TOKENS,
			...(pass === "metaphors"
				? { extra: DIRECT_JSON, readings: METAPHOR_READINGS }
				: {}),
			messages: (source) => [
				{
					role: "system",
					content: withPieceLanguage(REVIEW_PROMPTS[pass], source),
				},
				{ role: "user", content: `Draft:\n${source}` },
			],
			parse: (replies, source, stored) =>
				pass === "metaphors"
					? parseMetaphors(replies, source, stored)
					: parseReview(replies[0] ?? "", source, pass),
		});
	},
});
