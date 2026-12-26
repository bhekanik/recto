// @vitest-environment node
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { internalMutation } from "../_generated/server";
import schema from "../schema";
import { AI_CONSENT_VERSION } from "./consent";
import { sha256 } from "./request";
import * as runs from "./runs";

const USER = "owner-user";
const SOURCE = "The plan is a bridge to nowhere.";
const FOUND = JSON.stringify({
	groups: [
		{ metaphors: [{ text: "a bridge to nowhere" }], picture: "A bridge." },
	],
});

type Harness = TestConvex<typeof schema>;
type Reply = { content?: string; finishReason?: string; status?: number };

function harness(
	beforeAuthorizing: (
		call: number,
		ctx: MutationCtx,
	) => Promise<void> = async () => {},
): Harness {
	let call = 0;
	const authorizeNextCall = internalMutation(async (ctx, args) => {
		call += 1;
		await beforeAuthorizing(call, ctx);
		const original = runs.authorizeNextCall as unknown as {
			_handler: (ctx: MutationCtx, args: unknown) => Promise<unknown>;
		};
		return await original._handler(ctx, args);
	});
	const t = convexTest(schema, {
		"./ai/lab.ts": () => import("./lab"),
		"./ai/normalForm.ts": () => import("./normalForm"),
		"./ai/review.ts": () => import("./review"),
		"./ai/transform.ts": () => import("./transform"),
		"./ai/runs.ts": async () => ({ ...runs, authorizeNextCall }),
		"./ai/credentials.ts": () => import("./credentials"),
		"./ai/consent.ts": () => import("./consent"),
		"./_generated/api.js": () => import("../_generated/api"),
		"./_generated/server.js": () => import("../_generated/server"),
	});
	registerRateLimiter(t);
	return t;
}

function stubProvider(reply: (call: number) => Reply) {
	const provider = vi.fn(async () => {
		const call = provider.mock.calls.length;
		const { content = FOUND, finishReason = "stop", status } = reply(call);
		if (status)
			return Response.json({ error: { message: "refused" } }, { status });
		return Response.json({
			id: "completion",
			object: "chat.completion",
			created: 1,
			model: "model",
			usage: {
				prompt_tokens: 10,
				completion_tokens: 2,
				cost: call / 1_000_000,
			},
			choices: [
				{
					index: 0,
					logprobs: null,
					finish_reason: finishReason,
					message: { role: "assistant", content, refusal: null },
				},
			],
		});
	});
	vi.stubGlobal("fetch", provider);
	return provider;
}

async function seedDocument(t: Harness): Promise<Id<"documents">> {
	return await t.run(async (ctx) => {
		const documentId = await ctx.db.insert("documents", {
			userId: USER,
			title: "Draft",
			markdown: SOURCE,
			wordCount: 7,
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

async function findMetaphors(t: Harness) {
	await seedDocument(t);
	return await retry(t);
}

async function retry(t: Harness, requestId = "metaphors-request") {
	const documentId = await t.run(
		async (ctx) => (await ctx.db.query("documents").first())?._id,
	);
	if (!documentId) throw new Error("no document");
	return await t.withIdentity({ subject: USER }).action(api.ai.lab.review, {
		requestId,
		documentId,
		sourceNodeId: "source",
		sourceHash: await sha256(SOURCE),
		platform: "test",
		traceContent: false,
		pass: "metaphors",
	});
}

const stored = async (t: Harness) =>
	await t.run(async (ctx) => ({
		run: await ctx.db.query("aiRuns").unique(),
		active: await ctx.db.query("aiActiveRuns").collect(),
		costs: (await ctx.db.query("aiUsage").collect())
			.map((row) => row.costMicros)
			.sort(),
	}));

beforeEach(() => {
	vi.stubEnv("AI_UNMETERED_USER_IDS", USER);
	vi.stubEnv("OPENROUTER_API_KEY", "test-key");
	vi.stubEnv("LANGSMITH_TRACING", "false");
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("metaphor readings that run side by side", () => {
	it("records the cost of each reading", async () => {
		const t = harness();
		const provider = stubProvider(() => ({}));
		const result = await findMetaphors(t);
		expect(result.findings).toHaveLength(1);
		expect(provider).toHaveBeenCalledTimes(3);
		expect((await stored(t)).costs).toEqual([1, 2, 3]);
	});

	it("starts no further reading once consent is withdrawn, and keeps the cost of the one it sent", async () => {
		const t = harness(async (call, ctx) => {
			if (call !== 2) return;
			const consent = await ctx.db.query("aiConsents").unique();
			if (consent) await ctx.db.delete(consent._id);
		});
		const provider = stubProvider(() => ({}));
		await expect(findMetaphors(t)).rejects.toMatchObject({
			data: { code: "ai_consent_required" },
		});
		expect(provider).toHaveBeenCalledOnce();
		const { run, active, costs } = await stored(t);
		expect(run).toMatchObject({
			status: "failed",
			errorCode: "ai_consent_required",
		});
		expect(run?.output).toBeUndefined();
		expect(active).toEqual([]);
		expect(costs).toEqual([1]);
	});

	it("holds the text when a sent reading has no known outcome and consent is withdrawn", async () => {
		const t = harness(async (call, ctx) => {
			if (call !== 2) return;
			const consent = await ctx.db.query("aiConsents").unique();
			if (consent) await ctx.db.delete(consent._id);
		});
		const provider = stubProvider(() => ({ status: 504 }));
		await expect(findMetaphors(t)).rejects.toMatchObject({
			data: { code: "ai_consent_required" },
		});
		const { run, active } = await stored(t);
		expect(run).toMatchObject({
			status: "outcome_unknown",
			errorCode: "ai_consent_required",
		});
		expect(active).toHaveLength(1);

		await t.run(async (ctx) => {
			await ctx.db.insert("aiConsents", {
				userId: USER,
				version: AI_CONSENT_VERSION,
				acceptedAt: 2,
			});
		});
		await expect(retry(t)).rejects.toMatchObject({
			data: { code: "request_outcome_unknown" },
		});
		expect(provider).toHaveBeenCalledOnce();
	});

	it("keeps the text held, and the cost, while a sent reading is still open", async () => {
		let release = () => {};
		const open = new Promise<void>((resolve) => {
			release = resolve;
		});
		let sent = () => {};
		const firstSent = new Promise<void>((resolve) => {
			sent = resolve;
		});
		let refused = () => {};
		const secondRefused = new Promise<void>((resolve) => {
			refused = resolve;
		});
		const t = harness(async (call, ctx) => {
			if (call === 3) refused();
			if (call !== 2) return;
			await firstSent;
			const consent = await ctx.db.query("aiConsents").unique();
			if (consent) await ctx.db.delete(consent._id);
		});
		stubProvider(() => ({}));
		const answer = globalThis.fetch;
		vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
			sent();
			await open;
			return await answer(...args);
		});
		const first = findMetaphors(t);
		first.catch(() => {});
		await secondRefused;
		expect(await stored(t)).toMatchObject({
			run: { status: "provider_started" },
			active: [{}],
		});
		release();
		await expect(first).rejects.toMatchObject({
			data: { code: "ai_consent_required" },
		});
		expect((await stored(t)).costs).toEqual([1]);
	});

	it("counts each reading against the request limit", async () => {
		const t = harness();
		stubProvider(() => ({}));
		await findMetaphors(t);
		for (let i = 0; i < 5; i++) {
			await t
				.withIdentity({ subject: USER })
				.mutation(api.ai.runs.acknowledge, {
					requestId: i ? `again-${i}` : "metaphors-request",
				});
			await retry(t, `again-${i + 1}`);
		}
		await t
			.withIdentity({ subject: USER })
			.mutation(api.ai.runs.acknowledge, { requestId: "again-5" });
		await expect(retry(t, "again-6")).rejects.toMatchObject({
			data: { code: "ai_rate_limited" },
		});
	});

	it("uses the readings that arrived when the provider refuses one", async () => {
		const t = harness();
		stubProvider((call) => (call === 2 ? { status: 503 } : {}));
		expect((await findMetaphors(t)).findings).toHaveLength(1);
		const { run, costs } = await stored(t);
		expect(run?.status).toBe("succeeded");
		expect(costs).toEqual([1, 3]);
	});

	it("does not use a reading the provider breaks off, but records what it cost", async () => {
		const t = harness();
		stubProvider((call) =>
			call === 1 ? {} : { finishReason: "error", content: '{"groups":[]}' },
		);
		expect((await findMetaphors(t)).findings).toHaveLength(1);
		expect((await stored(t)).costs).toEqual([1, 2, 3]);
	});

	it("does not use a reading cut at the token limit", async () => {
		const t = harness();
		stubProvider((call) =>
			call === 1 ? { content: '{"groups":[]}' } : { finishReason: "length" },
		);
		expect((await findMetaphors(t)).findings).toEqual([]);
		expect((await stored(t)).costs).toEqual([1, 2, 3]);
	});

	it("fails safely when every reading is cut at the token limit", async () => {
		const t = harness();
		stubProvider(() => ({ finishReason: "length" }));
		await expect(findMetaphors(t)).rejects.toMatchObject({
			data: { code: "ai_text_too_long" },
		});
		const { run, active, costs } = await stored(t);
		expect(run?.status).toBe("failed");
		expect(active).toEqual([]);
		expect(costs).toEqual([1, 2, 3]);
	});

	it("fails when the provider breaks off every reading", async () => {
		const t = harness();
		stubProvider(() => ({ finishReason: "error" }));
		await expect(findMetaphors(t)).rejects.toThrow("stopped before");
		const { run, costs } = await stored(t);
		expect(run?.status).toBe("outcome_unknown");
		expect(costs).toEqual([1, 2, 3]);
	});
});

it("records no cost for a run that never reached the provider", async () => {
	const t = harness();
	const documentId = await seedDocument(t);
	const begun = await t.mutation(internal.ai.runs.begin, {
		userId: USER,
		requestId: "never-sent",
		kind: "lab",
		documentId,
		sourceNodeId: "source",
		sourceHash: await sha256(SOURCE),
		expectedSourceMarkdown: SOURCE,
		requestHash: "hash",
		model: "model",
	});
	const runId = begun.run._id;
	await t.mutation(internal.ai.runs.finishError, {
		runId,
		userId: USER,
		errorCode: "ai_credential_required",
		outcomeUnknown: false,
	});
	const settled = await t.mutation(internal.ai.runs.recordUsage, {
		runId,
		userId: USER,
		callIndex: 0,
		usage: {
			promptTokens: 1,
			completionTokens: 1,
			reasoningTokens: 0,
			costMicros: 1,
			latencyMs: 1,
		},
	});
	expect(settled).toEqual({ recorded: false });
});

describe("a draft that is not in normal form", () => {
	const SAVED = "A *first* line.\n\nIt has various forms.\n";
	const SHOWN = "A _first_ line.\n\nIt has various forms.\n";
	const PASSAGE = "It has various forms.";

	async function rewrite(t: Harness, text: string) {
		const documentId = await seedDocument(t);
		await t.run(async (ctx) => {
			await ctx.db.patch(documentId, { markdown: SAVED });
		});
		return await t.withIdentity({ subject: USER }).action(api.ai.lab.rewrite, {
			requestId: "rewrite-request",
			documentId,
			sourceNodeId: "source",
			sourceHash: await sha256(text),
			platform: "test",
			traceContent: false,
			passage: PASSAGE,
			passageFrom: text.indexOf(PASSAGE),
			problem: "Vague.",
		});
	}
	const REPLY = JSON.stringify({ alternatives: ["It has three forms."] });

	it.each([
		["the saved text", SAVED],
		["its normal form", SHOWN],
	])("is read as %s when the screen shows that", async (_which, text) => {
		const t = harness();
		const provider = stubProvider(() => ({ content: REPLY }));
		const { rewrites } = await rewrite(t, text);
		expect(rewrites).toEqual(["It has three forms."]);
		const [, init] = provider.mock.calls[0] as unknown as [string, RequestInit];
		expect(String(init.body)).toContain(text.slice(0, 15));
		const { run } = await stored(t);
		expect(run).toMatchObject({ applicable: true, sourceMarkdown: SAVED });
		const document = await t.run(
			async (ctx) => await ctx.db.query("documents").first(),
		);
		expect(document?.markdown).toBe(SAVED);
	});

	it("is read for a rewrite of selected text, and refused for a review that would store its normal form", async () => {
		const t = harness();
		stubProvider(() => ({ status: 500 }));
		const documentId = await seedDocument(t);
		await t.run(async (ctx) => {
			await ctx.db.patch(documentId, { markdown: SAVED });
		});
		const writer = t.withIdentity({ subject: USER });
		const request = {
			documentId,
			sourceNodeId: "source",
			sourceHash: await sha256(SHOWN),
			platform: "test",
			traceContent: false,
		};
		await expect(
			writer.action(api.ai.review.run, {
				...request,
				requestId: "review-request",
				text: SHOWN,
			}),
		).rejects.toMatchObject({ data: { code: "document_changed" } });
		expect((await stored(t)).run).toBeNull();
		await writer
			.action(api.ai.transform.run, {
				...request,
				requestId: "transform-request",
				instruction: "Tighten.",
				selection: PASSAGE,
			})
			.catch(() => {});
		expect((await stored(t)).run).toMatchObject({
			kind: "transform",
			sourceMarkdown: SAVED,
			providerStartedAt: expect.any(Number),
		});
	});

	it("is refused when the screen shows other words", async () => {
		const t = harness();
		const provider = stubProvider(() => ({ content: REPLY }));
		await expect(
			rewrite(t, SHOWN.replace("first", "second")),
		).rejects.toMatchObject({ data: { code: "document_changed" } });
		expect(provider).not.toHaveBeenCalled();
	});

	it("is refused when the draft changes while Assist reads it", async () => {
		stubProvider(() => ({ content: REPLY }));
		const changing = harness(async (_call, ctx) => {
			const document = await ctx.db.query("documents").first();
			if (document)
				await ctx.db.patch(document._id, { markdown: `${SAVED}\nMore.\n` });
		});
		await expect(rewrite(changing, SHOWN)).rejects.toMatchObject({
			data: { code: "document_changed" },
		});
	});
});
