import { ConvexError } from "convex/values";
import { Client } from "langsmith";
import { wrapOpenAI } from "langsmith/wrappers/openai";
import OpenAI from "openai";
import { z } from "zod";
import { type AiErrorCode, isTextTooLong } from "./errors";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const AI_CHAT_MODEL = "z-ai/glm-5.2";
export const AI_EMBEDDING_MODEL = "openai/text-embedding-3-small";
export const AI_EMBEDDING_DIM = 1536;
export const TRACE_LIMIT_MS = 10_000;

export type ProviderUsage = {
	promptTokens: number;
	completionTokens: number;
	reasoningTokens: number;
	costMicros: number;
};

type ProviderUsageInput =
	| {
			prompt_tokens?: number;
			completion_tokens?: number;
			cost?: number;
			completion_tokens_details?: { reasoning_tokens?: number };
	  }
	| null
	| undefined;
const providerUsageSchema = z.object({
	prompt_tokens: z.number().nonnegative().optional(),
	completion_tokens: z.number().nonnegative().optional(),
	cost: z.number().nonnegative().optional(),
	completion_tokens_details: z
		.object({ reasoning_tokens: z.number().nonnegative().optional() })
		.optional(),
});

export function parseProviderUsage(value: ProviderUsageInput): ProviderUsage {
	const usage = providerUsageSchema.safeParse(value).data ?? {};
	return {
		promptTokens: Math.floor(usage.prompt_tokens ?? 0),
		completionTokens: Math.floor(usage.completion_tokens ?? 0),
		reasoningTokens: Math.floor(
			usage.completion_tokens_details?.reasoning_tokens ?? 0,
		),
		costMicros: Math.round((usage.cost ?? 0) * 1_000_000),
	};
}

const PROVIDER_REFUSAL_STATUSES = new Set([500, 502, 503]);

const BASE_REPLY_TOKENS = 2_048;
export const MAX_REPLY_TOKENS = 24_576;

export function replyTokensFor(bytes: number): number | null {
	const tokens = BASE_REPLY_TOKENS + Math.ceil(bytes / 2);
	return tokens > MAX_REPLY_TOKENS ? null : tokens;
}

export function providerOutcomeIsUnknown(error: Error): boolean {
	if (isTextTooLong(error)) return false;
	if (!(error instanceof OpenAI.APIError)) return true;
	const refused =
		PROVIDER_REFUSAL_STATUSES.has(error.status) ||
		(error.status >= 400 && error.status < 500 && error.status !== 408);
	return !refused;
}

type Refusal = { code: AiErrorCode; message: string };

function refusal(status: number): Refusal {
	switch (status) {
		case 401:
			return {
				code: "ai_credential_refused",
				message: "OpenRouter refused the key. Replace it, then try again.",
			};
		case 402:
			return {
				code: "ai_credit_required",
				message: "OpenRouter has no credit left. Add credit, then try again.",
			};
		case 403:
			return {
				code: "ai_request_refused",
				message:
					"OpenRouter blocked this request. The key may be over its limit, or the text may break a content rule.",
			};
		case 429:
			return {
				code: "ai_rate_limited",
				message: "Too many requests. Wait a minute and try again.",
			};
		case 400:
		case 404:
		case 413:
		case 422:
			return {
				code: "ai_request_invalid",
				message:
					"OpenRouter did not accept this request. The same request will fail again. A shorter passage may work.",
			};
		default:
			return {
				code: "ai_provider_unavailable",
				message: "OpenRouter could not answer. Try again in a minute.",
			};
	}
}

/**
 * A refusal with a code the apps can explain. Convex hides every error that is
 * not a `ConvexError`. An error whose outcome is unknown stays as it is.
 * Recto's own key or credit is not the writer's to fix.
 */
export function nameRefusal(error: Error, keySource: "byok" | "house"): Error {
	if (!(error instanceof OpenAI.APIError) || providerOutcomeIsUnknown(error)) {
		return error;
	}
	const isRectosAccount =
		keySource === "house" && [401, 402].includes(error.status);
	return new ConvexError(refusal(isRectosAccount ? 503 : error.status));
}

export class ProviderUsageSettlementError extends Error {
	constructor() {
		super("A completed provider call could not be recorded.");
		this.name = "ProviderUsageSettlementError";
	}
}

export type TracedProvider = {
	client: OpenAI & ReturnType<typeof wrapOpenAI>;
	keySource: "byok" | "house";
	langsmithRunId?: string;
	flush: () => Promise<void>;
};

export async function flushProvider(
	provider: Pick<TracedProvider, "flush">,
): Promise<void> {
	try {
		await provider.flush();
	} catch (error) {
		console.warn("LangSmith trace flush failed", error);
	}
}

export async function createProvider(args: {
	apiKey: string;
	userId: string;
	kind: "transform" | "review" | "lab" | "embed";
	keySource: "byok" | "house";
	documentId: string;
	platform: string;
	traceContent: boolean;
	traceAllowed: () => Promise<boolean>;
}): Promise<TracedProvider> {
	const raw = new OpenAI({
		apiKey: args.apiKey,
		baseURL: OPENROUTER_BASE_URL,
		maxRetries: 0,
		defaultHeaders: {
			"HTTP-Referer": "https://bhekani.com/recto",
			"X-Title": "Recto",
		},
	});
	if (
		!args.traceContent ||
		process.env.LANGSMITH_TRACING !== "true" ||
		!process.env.LANGSMITH_API_KEY
	) {
		return {
			client: wrapOpenAI(raw, { tracingEnabled: false }),
			keySource: args.keySource,
			flush: async () => {},
		};
	}
	let traceExpired = false;
	const assertInTime = () => {
		if (traceExpired) {
			throw new Error("AbortError: The trace took too long.");
		}
	};
	const tracingClient = new Client({
		apiKey: process.env.LANGSMITH_API_KEY,
		manualFlushMode: true,
		timeout_ms: 5_000,
		fetchImplementation: (async (input, init) => {
			assertInTime();
			if (!(await args.traceAllowed())) {
				throw new Error("AbortError: The writer no longer permits this trace.");
			}
			assertInTime();
			return await fetch(input, init);
		}) as typeof fetch,
	});
	const langsmithRunId = crypto.randomUUID();
	const hashedUserId = await crypto.subtle
		.digest("SHA-256", new TextEncoder().encode(args.userId))
		.then((digest) =>
			Array.from(new Uint8Array(digest), (byte) =>
				byte.toString(16).padStart(2, "0"),
			).join(""),
		);
	return {
		client: wrapOpenAI(raw, {
			id: langsmithRunId,
			name: `recto-${args.kind}`,
			project_name: process.env.LANGSMITH_PROJECT ?? "recto",
			client: tracingClient,
			metadata: {
				userHash: hashedUserId,
				kind: args.kind,
				keySource: args.keySource,
				documentId: args.documentId,
				platform: args.platform,
				traceContent: args.traceContent,
			},
		}),
		keySource: args.keySource,
		langsmithRunId,
		flush: async () => {
			const send = async () => {
				await new Promise((resolve) => setTimeout(resolve, 1));
				if (await args.traceAllowed()) await tracingClient.flush();
			};
			let limit: ReturnType<typeof setTimeout> | undefined;
			try {
				await Promise.race([
					send(),
					new Promise<void>((_resolve, reject) => {
						limit = setTimeout(() => {
							traceExpired = true;
							reject(new Error("The trace took too long."));
						}, TRACE_LIMIT_MS);
					}),
				]);
			} finally {
				clearTimeout(limit);
			}
		},
	};
}
