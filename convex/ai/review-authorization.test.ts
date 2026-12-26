// @vitest-environment node
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { AI_CONSENT_VERSION } from "./consent";
import { sha256 } from "./request";

const modules = {
	"./ai/review.ts": () => import("./review"),
	"./ai/transform.ts": () => import("./transform"),
	"./ai/runs.ts": () => import("./runs"),
	"./ai/credentials.ts": () => import("./credentials"),
	"./ai/consent.ts": () => import("./consent"),
	"./review.ts": () => import("../review"),
	"./_generated/api.js": () => import("../_generated/api"),
	"./_generated/server.js": () => import("../_generated/server"),
};

const USER = "owner-user";
const SOURCE = "A draft to review.";
const USAGE_PER_CALL = {
	prompt_tokens: 10,
	completion_tokens: 2,
	total_tokens: 12,
	cost: 0.000021,
};

type Harness = TestConvex<typeof schema>;

beforeEach(() => {
	vi.stubEnv("AI_UNMETERED_USER_IDS", USER);
	vi.stubEnv("OPENROUTER_API_KEY", "test-key");
	vi.stubEnv("LANGSMITH_TRACING", "false");
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

async function seedDocument(t: Harness): Promise<Id<"documents">> {
	return await t.run(async (ctx) => {
		const documentId = await ctx.db.insert("documents", {
			userId: USER,
			title: "Draft",
			markdown: SOURCE,
			wordCount: 4,
			currentNodeId: "source",
			createdAt: 1,
			updatedAt: 1,
		});
		await ctx.db.insert("docNodes", {
			documentId,
			nodeId: "source",
			parentNodeId: null,
			patch: "",
			snapshot: SOURCE,
			selection: null,
			origin: "edit",
			createdAt: 1,
		});
		await ctx.db.insert("aiConsents", {
			userId: USER,
			version: AI_CONSENT_VERSION,
			acceptedAt: 1,
		});
		return documentId;
	});
}

function stubTracing(duringSetup: () => Promise<void> = async () => {}) {
	vi.stubEnv("LANGSMITH_TRACING", "true");
	vi.stubEnv("LANGSMITH_API_KEY", "trace-key");
	const provider = globalThis.fetch;
	const traces: string[] = [];
	vi.stubGlobal(
		"fetch",
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input instanceof Request ? input.url : input);
			if (!url.includes("smith.langchain.com"))
				return await provider(input, init);
			if (url.endsWith("/info")) await duringSetup();
			else traces.push(await new Response(init?.body).text());
			return Response.json({});
		},
	);
	return traces;
}

function stubProvider(duringFirstCall: () => Promise<void>) {
	const provider = vi.fn(async () => {
		const first = provider.mock.calls.length === 1;
		if (first) await duringFirstCall();
		return Response.json({
			id: "completion",
			object: "chat.completion",
			created: 1,
			model: "model",
			usage: USAGE_PER_CALL,
			choices: [
				{
					index: 0,
					logprobs: null,
					finish_reason: first ? "tool_calls" : "stop",
					message: {
						role: "assistant",
						content: first ? null : "Done",
						refusal: null,
						tool_calls: first
							? [
									{
										id: "call-1",
										type: "function",
										function: {
											name: "create_comment",
											arguments: JSON.stringify({
												quote: "draft",
												body: "Say which draft.",
											}),
										},
									},
								]
							: undefined,
					},
				},
			],
		});
	});
	vi.stubGlobal("fetch", provider);
	return provider;
}

async function requestReview(
	t: Harness,
	documentId: Id<"documents">,
	traceContent = false,
) {
	return await t.withIdentity({ subject: USER }).action(api.ai.review.run, {
		requestId: "review-request",
		documentId,
		sourceNodeId: "source",
		sourceHash: await sha256(SOURCE),
		text: SOURCE,
		platform: "test",
		traceContent,
	});
}

const withdrawals = [
	{
		name: "consent is withdrawn",
		code: "ai_consent_required",
		change: async (t: Harness) => {
			await t
				.withIdentity({ subject: USER })
				.mutation(api.ai.consent.revoke, {});
		},
	},
	{
		name: "consent is withdrawn and given again",
		code: "ai_consent_required",
		change: async (t: Harness) => {
			const writer = t.withIdentity({ subject: USER });
			await writer.mutation(api.ai.consent.revoke, {});
			await writer.mutation(api.ai.consent.accept, {
				version: AI_CONSENT_VERSION,
			});
		},
	},
	{
		name: "the document is shared",
		code: "document_shared",
		change: async (t: Harness, documentId: Id<"documents">) => {
			await t.run(async (ctx) => {
				await ctx.db.insert("documentShares", {
					documentId,
					ownerUserId: USER,
					granteeEmail: "reader@example.com",
					role: "commenter",
					createdAt: 2,
				});
			});
		},
	},
	{
		name: "account deletion starts",
		code: "account_deletion_in_progress",
		change: async (t: Harness) => {
			await t.run(async (ctx) => {
				await ctx.db.insert("accountDeletions", {
					userId: USER,
					startedAt: 2,
					updatedAt: 2,
					phase: "rows",
				});
			});
		},
	},
];

describe("a review that makes several provider calls", () => {
	it("sends the follow-up while the writer's permission stands", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const documentId = await seedDocument(t);
		const provider = stubProvider(async () => {});
		await expect(requestReview(t, documentId)).resolves.toMatchObject({
			commentsPlaced: 1,
		});
		expect(provider).toHaveBeenCalledTimes(2);
	});

	it.each(withdrawals)("sends nothing more once $name", async ({
		code,
		change,
	}) => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const documentId = await seedDocument(t);
		const provider = stubProvider(async () => await change(t, documentId));
		await expect(requestReview(t, documentId)).rejects.toMatchObject({
			data: { code },
		});
		expect(provider).toHaveBeenCalledOnce();
		const stored = await t.run(async (ctx) => ({
			run: await ctx.db.query("aiRuns").unique(),
			active: await ctx.db.query("aiActiveRuns").collect(),
			usage: await ctx.db.query("aiUsage").collect(),
			comments: await ctx.db.query("comments").collect(),
		}));
		expect(stored.run).toMatchObject({ status: "failed", errorCode: code });
		expect(stored.active).toEqual([]);
		expect(stored.usage.map((row) => row.costMicros)).toEqual([21]);
		expect(stored.comments).toEqual([]);
	});
});

describe("a traced review", () => {
	it("sends its trace while the writer's permission stands", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const documentId = await seedDocument(t);
		stubProvider(async () => {});
		const traces = stubTracing();
		await requestReview(t, documentId, true);
		expect(traces).toHaveLength(1);
		expect(traces[0]).toContain(SOURCE);
		expect(traces[0]).toContain("Done");
	});

	it.each(
		withdrawals,
	)("sends no trace once $name during a provider call", async ({
		code,
		change,
	}) => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const documentId = await seedDocument(t);
		stubProvider(async () => await change(t, documentId));
		const traces = stubTracing();
		await expect(requestReview(t, documentId, true)).rejects.toMatchObject({
			data: { code },
		});
		expect(traces).toEqual([]);
	});

	it.each(
		withdrawals,
	)("sends no trace once $name while the trace is being prepared", async ({
		change,
	}) => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const documentId = await seedDocument(t);
		stubProvider(async () => {});
		const traces = stubTracing(async () => await change(t, documentId));
		await requestReview(t, documentId, true).catch(() => {});
		expect(traces).toEqual([]);
	});
});

describe("a rewrite the provider breaks off", () => {
	function stubStream(content: string, finishReason: string) {
		const event = (value: object) => `data: ${JSON.stringify(value)}\n\n`;
		const chunk = (content: string, finish_reason: string | null) =>
			event({ choices: [{ index: 0, delta: { content }, finish_reason }] });
		const body = [
			chunk(content, null),
			chunk("", finishReason),
			event({ choices: [], usage: USAGE_PER_CALL }),
			"data: [DONE]\n\n",
		].join("");
		const provider = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) =>
				new Response(body, {
					headers: { "Content-Type": "text/event-stream" },
				}),
		);
		vi.stubGlobal("fetch", provider);
		return provider;
	}

	async function rewrite(
		t: Harness,
		documentId: Id<"documents">,
		requestId: string,
		selection = SOURCE,
	) {
		return await t
			.withIdentity({ subject: USER })
			.action(api.ai.transform.run, {
				requestId,
				documentId,
				sourceNodeId: "source",
				sourceHash: await sha256(SOURCE),
				instruction: "Tighten",
				selection,
				platform: "web",
				traceContent: false,
			});
	}

	it("is refused at the token limit, paid for, and can be asked for again", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const documentId = await seedDocument(t);
		stubStream("Half a sent", "length");
		await expect(rewrite(t, documentId, "cut")).rejects.toMatchObject({
			data: { code: "ai_text_too_long" },
		});
		const { runs, usage } = await t.run(async (ctx) => ({
			runs: await ctx.db.query("aiRuns").collect(),
			usage: await ctx.db.query("aiUsage").collect(),
		}));
		expect(runs).toMatchObject([
			{ status: "failed", errorCode: "ai_text_too_long" },
		]);
		expect(runs[0]?.output).toBeUndefined();
		expect(usage).toMatchObject([{ costMicros: 21 }]);

		stubStream("A whole sentence.", "stop");
		expect(await rewrite(t, documentId, "again")).toMatchObject({
			kind: "generated",
		});
	});

	it("is never sent when the selection cannot fit in one reply", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const documentId = await seedDocument(t);
		const provider = stubStream("Text", "stop");
		const limitOf = (call: number) =>
			JSON.parse(String(provider.mock.calls[call]?.[1]?.body)).max_tokens;
		await rewrite(t, documentId, "long", "word ".repeat(2_000));
		expect(limitOf(0)).toBeGreaterThan(5_000);
		await expect(
			rewrite(t, documentId, "too-long", "word ".repeat(10_000)),
		).rejects.toMatchObject({ data: { code: "ai_text_too_long" } });
		expect(provider).toHaveBeenCalledTimes(1);
	});

	it("is not kept as the finished text", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const documentId = await seedDocument(t);
		stubStream("Half a sent", "error");
		await expect(rewrite(t, documentId, "broken-off")).rejects.toThrow(
			"stopped before",
		);
		const runs = await t.run((ctx) => ctx.db.query("aiRuns").collect());
		expect(runs).toMatchObject([{ status: "outcome_unknown" }]);
		expect(runs[0]?.output).toBeUndefined();
	});
});
