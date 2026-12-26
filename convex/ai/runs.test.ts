import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { getDocumentSize } from "convex/values";
import { convexTest, type TestConvex } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { AI_RUN_LIFETIME_MS } from "./limits";

const modules = {
	"./ai/runs.ts": () => import("./runs"),
	"./ai/limits.ts": () => import("./limits"),
	"./documents.ts": () => import("../documents"),
	"./review.ts": () => import("../review"),
	"./embeddings.ts": () => import("../embeddings"),
	"./documentCleanup.ts": () => import("../documentCleanup"),
	"./blobReferences.ts": () => import("../blobReferences"),
	"./accountGuard.ts": () => import("../accountGuard"),
	"./_generated/api.js": () => import("../_generated/api"),
	"./_generated/server.js": () => import("../_generated/server"),
};

const USER = "owner-user";

async function seedRun(
	t: ReturnType<typeof convexTest>,
	status: "reserved" | "provider_started" = "provider_started",
) {
	return await t.run(async (ctx) => {
		const now = Date.now();
		const documentId = await ctx.db.insert("documents", {
			userId: USER,
			title: "Draft",
			markdown: "source",
			wordCount: 1,
			currentNodeId: "source",
			createdAt: 1,
			updatedAt: 1,
		});
		await ctx.db.insert("docNodes", {
			documentId,
			nodeId: "source",
			parentNodeId: null,
			patch: "",
			snapshot: "source",
			selection: null,
			origin: "edit",
			createdAt: 1,
		});
		await ctx.db.insert("aiConsents", {
			userId: USER,
			version: 1,
			acceptedAt: 1,
		});
		const runId = await ctx.db.insert("aiRuns", {
			userId: USER,
			requestId: crypto.randomUUID(),
			kind: "transform",
			documentId,
			sourceNodeId: "source",
			sourceHash: "a".repeat(64),
			sourceMarkdown: "source",
			requestHash: "b".repeat(64),
			model: "model",
			status,
			keySource: status === "provider_started" ? "house" : undefined,
			createdAt: now,
			updatedAt: now,
		});
		return { documentId, runId };
	});
}

async function settleRun(
	t: ReturnType<typeof convexTest>,
	runId: Awaited<ReturnType<typeof seedRun>>["runId"],
) {
	return await t.mutation(internal.ai.runs.succeed, {
		runId,
		userId: USER,
		output: "result",
		expectedSourceMarkdown: "source",
		usage: {
			promptTokens: 1,
			completionTokens: 1,
			reasoningTokens: 0,
			costMicros: 2,
			latencyMs: 1,
		},
	});
}

async function seedReviewRun(t: ReturnType<typeof convexTest>) {
	const seeded = await seedRun(t);
	await t.run(async (ctx) => {
		await ctx.db.patch(seeded.runId, {
			kind: "review",
			providerStartedAt: 1,
			consentAcceptedAt: 1,
		});
		await ctx.db.insert("aiUsage", {
			userId: USER,
			runId: seeded.runId,
			callIndex: 0,
			kind: "review",
			model: "model",
			promptTokens: 1,
			completionTokens: 1,
			reasoningTokens: 0,
			costMicros: 1,
			keySource: "house",
			latencyMs: 1,
			documentId: seeded.documentId,
			createdAt: 1,
		});
	});
	return seeded;
}

async function startRun(
	t: ReturnType<typeof convexTest>,
	documentId: Awaited<ReturnType<typeof seedRun>>["documentId"],
	requestId: string,
	kind: "transform" | "review" | "lab" | "embed" = "transform",
) {
	return await t.mutation(internal.ai.runs.begin, {
		userId: USER,
		requestId,
		kind,
		documentId,
		sourceNodeId: "source",
		sourceHash: "a".repeat(64),
		expectedSourceMarkdown: "source",
		requestHash: "b".repeat(64),
		model: "model",
	});
}

async function ageRun(
	t: ReturnType<typeof convexTest>,
	runId: Awaited<ReturnType<typeof seedRun>>["runId"],
	age: number,
) {
	await t.run(async (ctx) => {
		const run = await ctx.db.get(runId);
		const at = Date.now() - age;
		await ctx.db.patch(runId, {
			updatedAt: at,
			providerStartedAt: run?.status === "reserved" ? undefined : at,
		});
	});
}

async function usageOf(
	t: TestConvex<typeof schema>,
	runId: Awaited<ReturnType<typeof seedRun>>["runId"],
) {
	return await t.run(
		async (ctx) =>
			await ctx.db
				.query("aiUsage")
				.withIndex("by_run", (q) => q.eq("runId", runId))
				.collect(),
	);
}

describe("AI runs that never settle", () => {
	it.each([
		"reserved",
		"provider_started",
		"outcome_unknown",
	] as const)("frees the text once a %s run is older than any action", async (status) => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t);
		await t.run(async (ctx) => {
			await ctx.db.patch(runId, { status });
			await ctx.db.insert("aiActiveRuns", {
				userId: USER,
				documentId,
				kind: "transform",
				runId,
				sourceNodeId: "source",
				updatedAt: Date.now(),
			});
		});
		const latest = async () =>
			await t
				.withIdentity({ subject: USER })
				.query(api.ai.runs.latestRecoverable, {
					documentId,
					kind: "transform",
				});

		await ageRun(t, runId, AI_RUN_LIFETIME_MS - 60_000);
		await expect(startRun(t, documentId, "too-soon")).rejects.toThrow(
			"earlier AI request",
		);
		await expect(latest()).resolves.toMatchObject({ _id: runId });

		await ageRun(t, runId, AI_RUN_LIFETIME_MS);
		await expect(latest()).resolves.toBeNull();
		const next = await startRun(t, documentId, "after-lifetime");
		expect(next).toMatchObject({ replay: false, run: { status: "reserved" } });
		await expect(latest()).resolves.toMatchObject({ _id: next.run._id });
	});

	it("restarts a stopped request under its own id only if it never reached the provider", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t, "reserved");
		const requestId = await t.run(
			async (ctx) => (await ctx.db.get(runId))?.requestId ?? "",
		);
		await ageRun(t, runId, AI_RUN_LIFETIME_MS);
		const restarted = await startRun(t, documentId, requestId);
		expect(restarted).toMatchObject({
			replay: false,
			run: { requestId, status: "reserved" },
		});
		await t.mutation(internal.ai.runs.markProviderStarted, {
			runId: restarted.run._id,
			userId: USER,
			keySource: "house",
			expectedSourceMarkdown: "source",
		});
		await ageRun(t, restarted.run._id, AI_RUN_LIFETIME_MS);
		await expect(startRun(t, documentId, requestId)).resolves.toMatchObject({
			replay: true,
			run: { _id: restarted.run._id, status: "provider_started" },
		});
	});

	it("bills a late transform but never offers it over the newer run", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t, "reserved");
		await t.run(async (ctx) => await ctx.db.delete(runId));
		const first = await startRun(t, documentId, "first");
		await t.mutation(internal.ai.runs.markProviderStarted, {
			runId: first.run._id,
			userId: USER,
			keySource: "house",
			expectedSourceMarkdown: "source",
		});
		await ageRun(t, first.run._id, AI_RUN_LIFETIME_MS);
		const second = await startRun(t, documentId, "second");

		await expect(settleRun(t, first.run._id)).resolves.toMatchObject({
			committed: true,
			applicable: false,
		});
		expect((await usageOf(t, first.run._id)).map((r) => r.costMicros)).toEqual([
			2,
		]);
		await expect(
			t.withIdentity({ subject: USER }).query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toMatchObject({ _id: second.run._id });
	});

	it("writes nothing from a late review the writer already released", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedReviewRun(t);
		await ageRun(t, runId, AI_RUN_LIFETIME_MS);
		const writer = t.withIdentity({ subject: USER });
		const requestId = await t.run(
			async (ctx) => (await ctx.db.get(runId))?.requestId ?? "",
		);
		await expect(
			writer.mutation(api.ai.runs.cancel, { requestId }),
		).resolves.toEqual({ cancelled: true });
		await expect(
			writer.mutation(api.ai.runs.acknowledge, { requestId }),
		).resolves.toMatchObject({ acknowledged: true });
		await expect(
			t.mutation(internal.review.applyAiReview, {
				runId,
				userId: USER,
				documentId,
				sourceNodeId: "source",
				sourceText: "source",
				comments: [
					{
						anchor: { quote: "source", prefix: "", suffix: "", offsetHint: 0 },
						body: "Too late.",
					},
				],
				commentsTotal: 1,
				branchMarkdown: "late source",
				editsApplied: 1,
				editsTotal: 1,
			}),
		).resolves.toMatchObject({ applicable: false, branchId: null });
		expect(
			await t.run(async (ctx) => await ctx.db.query("comments").collect()),
		).toEqual([]);
		expect(await usageOf(t, runId)).toHaveLength(1);
	});

	it.each([
		{ name: "a new request", requestId: "newer" },
		{ name: "a retried request", requestId: "failed-before" },
	])("never lands a late result on top of $name when the stopped run holds no active row", async ({
		requestId,
	}) => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t);
		await t.run(async (ctx) => {
			await ctx.db.insert("aiRuns", {
				userId: USER,
				requestId: "failed-before",
				kind: "transform",
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				sourceMarkdown: "source",
				requestHash: "b".repeat(64),
				model: "model",
				status: "failed",
				createdAt: 1,
				updatedAt: 1,
			});
		});
		await ageRun(t, runId, AI_RUN_LIFETIME_MS - 60_000);
		await expect(startRun(t, documentId, requestId)).rejects.toThrow(
			"earlier AI request",
		);
		await ageRun(t, runId, AI_RUN_LIFETIME_MS);
		await expect(startRun(t, documentId, requestId)).resolves.toMatchObject({
			replay: false,
		});
		await expect(settleRun(t, runId)).resolves.toMatchObject({
			committed: true,
			applicable: false,
		});
	});

	it("still offers a late result that nothing has replaced", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedRun(t);
		await ageRun(t, runId, AI_RUN_LIFETIME_MS);
		await expect(settleRun(t, runId)).resolves.toMatchObject({
			applicable: true,
		});
		await expect(
			t.withIdentity({ subject: USER }).query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toMatchObject({ _id: runId, output: "result" });
	});
});

describe("a request that another attempt overtook", () => {
	it.each([
		"transform",
		"review",
		"lab",
		"embed",
	] as const)("cannot end the %s attempt that replaced it", async (kind) => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t, "reserved");
		await t.run(async (ctx) => await ctx.db.delete(runId));
		const writer = t.withIdentity({ subject: USER });
		const overtaken = await startRun(t, documentId, "same-id", kind);
		await writer.mutation(api.ai.runs.cancel, { requestId: "same-id" });
		const live = await startRun(t, documentId, "same-id", kind);
		expect(live.replay).toBe(false);
		const failOvertaken = async (errorCode: string) =>
			await t.mutation(internal.ai.runs.finishError, {
				runId: overtaken.run._id,
				userId: USER,
				errorCode,
				outcomeUnknown: false,
			});
		const start = async (id: typeof runId) =>
			await t.mutation(internal.ai.runs.markProviderStarted, {
				runId: id,
				userId: USER,
				keySource: "house",
				expectedSourceMarkdown: "source",
			});

		await failOvertaken("ai_credential_required");
		await expect(
			writer.query(api.ai.runs.get, { requestId: "same-id" }),
		).resolves.toMatchObject({ status: "reserved" });

		await expect(start(overtaken.run._id)).resolves.toEqual({ started: false });
		await expect(start(live.run._id)).resolves.toEqual({ started: true });
		await failOvertaken("request_conflict");
		await expect(settleRun(t, live.run._id)).resolves.toMatchObject({
			committed: true,
			applicable: true,
		});
		expect(await usageOf(t, live.run._id)).toHaveLength(1);
	});
});

describe("an embedding request that never settles", () => {
	async function stopEmbedding(
		t: TestConvex<typeof schema>,
		status: "provider_started" | "outcome_unknown",
	) {
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t);
		await t.run(async (ctx) => {
			await ctx.db.patch(runId, {
				kind: "embed",
				requestId: "embed-id",
				status,
			});
		});
		await ageRun(t, runId, AI_RUN_LIFETIME_MS);
		return { documentId, runId };
	}

	it.each([
		"provider_started",
		"outcome_unknown",
	] as const)("embeds the text again after a %s attempt, once for all callers", async (status) => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await stopEmbedding(t, status);
		await ageRun(t, runId, AI_RUN_LIFETIME_MS - 60_000);
		await expect(
			startRun(t, documentId, "embed-id", "embed"),
		).resolves.toMatchObject({ replay: true, run: { _id: runId } });
		await ageRun(t, runId, AI_RUN_LIFETIME_MS);
		const stopped = await t.run(async (ctx) => await ctx.db.get(runId));

		const callers = await Promise.all([
			startRun(t, documentId, "embed-id", "embed"),
			startRun(t, documentId, "embed-id", "embed"),
		]);
		expect(callers.map((begun) => begun.replay).sort()).toEqual([false, true]);
		expect(callers[0]?.run._id).toBe(callers[1]?.run._id);
		expect(callers[0]?.run._id).not.toBe(runId);
		expect(callers[0]?.run.requestId).not.toBe("embed-id");
		expect(await t.run(async (ctx) => await ctx.db.get(runId))).toEqual(
			stopped,
		);
	});

	it("replays the newest attempt, even after the first one settles late", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await stopEmbedding(t, "provider_started");
		const second = await startRun(t, documentId, "embed-id", "embed");
		await t.mutation(internal.ai.runs.markProviderStarted, {
			runId: second.run._id,
			userId: USER,
			keySource: "house",
			expectedSourceMarkdown: "source",
		});
		await ageRun(t, second.run._id, AI_RUN_LIFETIME_MS);
		const third = await startRun(t, documentId, "embed-id", "embed");
		await t.mutation(internal.ai.runs.markProviderStarted, {
			runId: third.run._id,
			userId: USER,
			keySource: "house",
			expectedSourceMarkdown: "source",
		});
		expect(new Set([runId, second.run._id, third.run._id]).size).toBe(3);
		await settleRun(t, third.run._id);
		await settleRun(t, runId);
		await expect(
			startRun(t, documentId, "embed-id", "embed"),
		).resolves.toMatchObject({
			replay: true,
			run: { _id: third.run._id, status: "succeeded", output: "result" },
		});
		expect(await usageOf(t, runId)).toHaveLength(1);
	});
});

describe("AI run durability", () => {
	it.each([
		"failed",
		"cancelled",
	] as const)("fully resets an acknowledged %s run before retry", async (status) => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t);
		const original = await t.run(async (ctx) => {
			await ctx.db.patch(runId, {
				status,
				keySource: undefined,
				output: "stale output",
				errorCode: "stale_error",
				langsmithRunId: "stale-trace",
				providerStartedAt: 2,
				completedAt: 3,
				acknowledgedAt: 4,
				applicable: true,
			});
			return await ctx.db.get(runId);
		});
		if (!original) throw new Error("missing seeded run");
		const retried = await t.mutation(internal.ai.runs.begin, {
			userId: USER,
			requestId: original.requestId,
			kind: "transform",
			documentId,
			sourceNodeId: "source",
			sourceHash: "a".repeat(64),
			expectedSourceMarkdown: "source",
			requestHash: "b".repeat(64),
			model: "model",
		});
		expect(retried).toMatchObject({
			replay: false,
			run: { status: "reserved" },
		});
		expect(retried.run).not.toHaveProperty("acknowledgedAt");
		expect(retried.run).not.toHaveProperty("applicable");
		expect(retried.run).not.toHaveProperty("output");
		expect(retried.run).not.toHaveProperty("errorCode");
		expect(retried.run).not.toHaveProperty("langsmithRunId");
		const owner = t.withIdentity({ subject: USER });
		await expect(
			owner.query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toMatchObject({ _id: retried.run._id, status: "reserved" });
		await expect(
			t.mutation(internal.ai.runs.begin, {
				userId: USER,
				requestId: `concurrent-${status}`,
				kind: "transform",
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				expectedSourceMarkdown: "source",
				requestHash: status.padEnd(64, "x"),
				model: "model",
			}),
		).rejects.toThrow("earlier AI request");
		await expect(
			t.mutation(internal.ai.runs.markProviderStarted, {
				runId: retried.run._id,
				userId: USER,
				keySource: "house",
				expectedSourceMarkdown: "source",
			}),
		).resolves.toMatchObject({ started: true });
		await expect(
			owner.query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toMatchObject({
			_id: retried.run._id,
			status: "provider_started",
		});
	});

	it.each([
		"reserved",
		"provider_started",
		"outcome_unknown",
		"succeeded",
	] as const)("does not let a terminal same-id retry displace an active %s run", async (activeStatus) => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t);
		const { activeId, requestId, requestHash } = await t.run(async (ctx) => {
			await ctx.db.patch(runId, {
				status: "failed",
				keySource: undefined,
				completedAt: 2,
				acknowledgedAt: 3,
			});
			const requestId = `active-${activeStatus}`;
			const requestHash = activeStatus.padEnd(64, "x");
			const activeId = await ctx.db.insert("aiRuns", {
				userId: USER,
				requestId,
				kind: "transform",
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				sourceMarkdown: "source",
				requestHash,
				model: "model",
				status: activeStatus,
				keySource: activeStatus === "reserved" ? undefined : ("house" as const),
				output: activeStatus === "succeeded" ? "active output" : undefined,
				applicable: activeStatus === "succeeded" ? true : undefined,
				providerStartedAt: activeStatus === "reserved" ? undefined : Date.now(),
				consentAcceptedAt: activeStatus === "reserved" ? undefined : 1,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});
			await ctx.db.insert("aiActiveRuns", {
				userId: USER,
				documentId,
				kind: "transform",
				runId: activeId,
				sourceNodeId: "source",
				updatedAt: 4,
			});
			return { activeId, requestId, requestHash };
		});
		const original = await t.run(async (ctx) => await ctx.db.get(runId));
		if (!original) throw new Error("missing seeded run");
		await expect(
			t.mutation(internal.ai.runs.begin, {
				userId: USER,
				requestId: original.requestId,
				kind: "transform",
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				expectedSourceMarkdown: "source",
				requestHash: original.requestHash,
				model: "model",
			}),
		).rejects.toThrow("earlier AI request");
		await expect(
			t.run(async (ctx) => ({
				active: await ctx.db.query("aiActiveRuns").unique(),
				original: await ctx.db.get(runId),
				competitor: await ctx.db.get(activeId),
			})),
		).resolves.toMatchObject({
			active: { runId: activeId },
			original: { status: "failed", acknowledgedAt: 3 },
			competitor: { requestId, requestHash, status: activeStatus },
		});
	});

	it("cleans an invalid active row before retrying a terminal request", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t);
		const original = await t.run(async (ctx) => {
			await ctx.db.patch(runId, {
				status: "failed",
				keySource: undefined,
				completedAt: 2,
			});
			const staleId = await ctx.db.insert("aiRuns", {
				userId: USER,
				requestId: "stale-active",
				kind: "transform",
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				sourceMarkdown: "source",
				requestHash: "s".repeat(64),
				model: "model",
				status: "failed",
				createdAt: 1,
				updatedAt: 2,
			});
			await ctx.db.insert("aiActiveRuns", {
				userId: USER,
				documentId,
				kind: "transform",
				runId: staleId,
				sourceNodeId: "source",
				updatedAt: 2,
			});
			return await ctx.db.get(runId);
		});
		if (!original) throw new Error("missing seeded run");
		const retried = await startRun(t, documentId, original.requestId);
		expect(retried).toMatchObject({
			replay: false,
			run: { status: "reserved" },
		});
		await expect(
			t.run(async (ctx) => await ctx.db.query("aiActiveRuns").unique()),
		).resolves.toMatchObject({ runId: retried.run._id });
	});

	it("uses one active row despite a large acknowledged history", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t);
		await t.run(async (ctx) => {
			await ctx.db.insert("aiActiveRuns", {
				userId: USER,
				documentId,
				kind: "transform",
				runId,
				sourceNodeId: "source",
				updatedAt: 1,
			});
			for (let index = 0; index < 1_000; index += 1) {
				await ctx.db.insert("aiRuns", {
					userId: USER,
					requestId: `history-${index}`,
					kind: "transform",
					documentId,
					sourceNodeId: "source",
					sourceHash: "a".repeat(64),
					sourceMarkdown: "source",
					requestHash: `${index}`.padEnd(64, "h"),
					model: "model",
					status: "succeeded",
					output: "old",
					applicable: true,
					acknowledgedAt: index + 2,
					createdAt: index + 2,
					updatedAt: index + 2,
				});
			}
		});
		const owner = t.withIdentity({ subject: USER });
		await expect(
			owner.query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toMatchObject({ _id: runId });
		await expect(
			t.mutation(internal.ai.runs.begin, {
				userId: USER,
				requestId: "blocked-by-active",
				kind: "transform",
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				expectedSourceMarkdown: "source",
				requestHash: "b".repeat(64),
				model: "model",
			}),
		).rejects.toThrow("earlier AI request");
		await t.run(async (ctx) => {
			const active = await ctx.db.query("aiActiveRuns").unique();
			if (active) await ctx.db.delete(active._id);
			await ctx.db.patch(runId, {
				status: "failed",
				acknowledgedAt: 2_000,
			});
		});
		const begun = await t.mutation(internal.ai.runs.begin, {
			userId: USER,
			requestId: "after-large-history",
			kind: "transform",
			documentId,
			sourceNodeId: "source",
			sourceHash: "a".repeat(64),
			expectedSourceMarkdown: "source",
			requestHash: "c".repeat(64),
			model: "model",
		});
		expect(begun.replay).toBe(false);
		await expect(
			owner.query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toMatchObject({ requestId: "after-large-history" });
	});

	it("never recovers outputs refused by access or source fences", async () => {
		for (const fence of ["consent", "share", "delete", "source"] as const) {
			const t = convexTest(schema, modules);
			const { documentId, runId } = await seedRun(t);
			await t.run(async (ctx) => {
				if (fence === "consent") {
					const consent = await ctx.db.query("aiConsents").unique();
					if (consent) await ctx.db.delete(consent._id);
				} else if (fence === "share") {
					await ctx.db.insert("documentShares", {
						documentId,
						ownerUserId: USER,
						granteeEmail: "reader@example.com",
						role: "commenter",
						createdAt: 2,
					});
				} else if (fence === "delete") {
					await ctx.db.insert("aiDocumentDeletions", {
						documentId,
						userId: USER,
						createdAt: 2,
						updatedAt: 2,
					});
				} else {
					await ctx.db.patch(documentId, { currentNodeId: "changed" });
				}
			});
			const result = await settleRun(t, runId);
			expect(result.applicable).toBe(false);
			expect(
				await t.run(async (ctx) => (await ctx.db.get(runId))?.applicable),
			).toBe(false);
			const owner = t.withIdentity({ subject: USER });
			await expect(
				owner.query(api.ai.runs.latestRecoverable, {
					documentId,
					kind: "transform",
				}),
			).resolves.toBeNull();
		}
	});

	it("does not revive a succeeded output after consent is revoked and reaccepted", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t);
		await expect(settleRun(t, runId)).resolves.toMatchObject({
			applicable: true,
		});
		await t.run(async (ctx) => {
			const consent = await ctx.db.query("aiConsents").unique();
			if (consent) await ctx.db.delete(consent._id);
			await ctx.db.insert("aiConsents", {
				userId: USER,
				version: 1,
				acceptedAt: Date.now() + 1,
			});
		});
		const owner = t.withIdentity({ subject: USER });
		const recovered = await owner.query(api.ai.runs.get, {
			requestId:
				(await t.run(async (ctx) => await ctx.db.get(runId)))?.requestId ??
				"missing",
		});
		expect(recovered).toMatchObject({ applicable: false });
		expect(recovered && "output" in recovered).toBe(false);
		await expect(
			owner.query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toBeNull();
		const original = await t.run(async (ctx) => await ctx.db.get(runId));
		if (!original) throw new Error("missing seeded run");
		const replay = await t.mutation(internal.ai.runs.begin, {
			userId: USER,
			requestId: original.requestId,
			kind: "transform",
			documentId,
			sourceNodeId: "source",
			sourceHash: "a".repeat(64),
			expectedSourceMarkdown: "source",
			requestHash: original.requestHash,
			model: "model",
		});
		expect(replay).toMatchObject({
			replay: true,
			run: { applicable: false },
		});
		expect(replay.run).not.toHaveProperty("output");
		await expect(
			t.mutation(internal.ai.runs.begin, {
				userId: USER,
				requestId: "after-reconsent",
				kind: "transform",
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				expectedSourceMarkdown: "source",
				requestHash: "r".repeat(64),
				model: "model",
			}),
		).resolves.toMatchObject({ replay: false });
	});

	it("refuses an in-flight result after consent is revoked and reaccepted", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedRun(t);
		await t.run(async (ctx) => {
			await ctx.db.patch(runId, {
				providerStartedAt: 2,
				consentAcceptedAt: 1,
			});
			const consent = await ctx.db.query("aiConsents").unique();
			if (consent) await ctx.db.delete(consent._id);
			await ctx.db.insert("aiConsents", {
				userId: USER,
				version: 1,
				acceptedAt: 10,
			});
		});
		await expect(settleRun(t, runId)).resolves.toMatchObject({
			applicable: false,
		});
		const owner = t.withIdentity({ subject: USER });
		await expect(
			owner.query(api.ai.runs.get, {
				requestId:
					(await t.run(async (ctx) => await ctx.db.get(runId)))?.requestId ??
					"missing",
			}),
		).resolves.toMatchObject({ applicable: false });
		await expect(
			owner.query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toBeNull();
	});

	it("binds a retried provider attempt to the reaccepted consent epoch", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t);
		const original = await t.run(async (ctx) => {
			await ctx.db.patch(runId, {
				status: "failed",
				keySource: undefined,
				completedAt: 2,
				acknowledgedAt: 3,
			});
			const consent = await ctx.db.query("aiConsents").unique();
			if (consent) await ctx.db.delete(consent._id);
			await ctx.db.insert("aiConsents", {
				userId: USER,
				version: 1,
				acceptedAt: 10,
			});
			return await ctx.db.get(runId);
		});
		if (!original) throw new Error("missing seeded run");
		const retried = await startRun(t, documentId, original.requestId);
		expect(retried).toMatchObject({
			replay: false,
			run: { status: "reserved" },
		});
		await expect(
			t.mutation(internal.ai.runs.markProviderStarted, {
				runId: retried.run._id,
				userId: USER,
				keySource: "house",
				expectedSourceMarkdown: "source",
			}),
		).resolves.toMatchObject({ started: true });
		await expect(settleRun(t, retried.run._id)).resolves.toMatchObject({
			applicable: true,
		});
		const owner = t.withIdentity({ subject: USER });
		await expect(
			owner.query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toMatchObject({
			_id: retried.run._id,
			status: "succeeded",
			consentAcceptedAt: 10,
		});
		await expect(
			t.mutation(internal.ai.runs.begin, {
				userId: USER,
				requestId: "duplicate-after-retry",
				kind: "transform",
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				expectedSourceMarkdown: "source",
				requestHash: "d".repeat(64),
				model: "model",
			}),
		).rejects.toThrow("earlier AI request");
	});

	it("keeps maximum embedding rows below the Convex document limit", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const source = "x".repeat(950_000);
		const { documentId } = await t.run(async (ctx) => {
			const documentId = await ctx.db.insert("documents", {
				userId: USER,
				title: "Large draft",
				markdown: source,
				wordCount: 1,
				currentNodeId: "source",
				createdAt: 1,
				updatedAt: 1,
			});
			await ctx.db.insert("docNodes", {
				documentId,
				nodeId: "source",
				parentNodeId: null,
				patch: "",
				snapshot: source,
				selection: null,
				origin: "edit",
				createdAt: 1,
			});
			await ctx.db.insert("aiConsents", {
				userId: USER,
				version: 1,
				acceptedAt: 1,
			});
			return { documentId };
		});
		const request = {
			userId: USER,
			requestId: "maximum-embedding",
			kind: "embed" as const,
			documentId,
			sourceNodeId: "source",
			sourceHash: "a".repeat(64),
			expectedSourceMarkdown: source,
			requestHash: "b".repeat(64),
			model: "model",
		};
		const begun = await t.mutation(internal.ai.runs.begin, request);
		expect(begun.run).not.toHaveProperty("sourceMarkdown");
		await t.mutation(internal.ai.runs.markProviderStarted, {
			runId: begun.run._id,
			userId: USER,
			keySource: "house",
			expectedSourceMarkdown: source,
		});
		const output = JSON.stringify(
			Array.from({ length: 16 }, () => Array(1_536).fill(-0.1234567890123456)),
		);
		await expect(
			t.mutation(internal.ai.runs.succeed, {
				runId: begun.run._id,
				userId: USER,
				output,
				expectedSourceMarkdown: source,
				usage: {
					promptTokens: 1,
					completionTokens: 1,
					reasoningTokens: 0,
					costMicros: 1,
					latencyMs: 1,
				},
			}),
		).resolves.toMatchObject({ applicable: true });
		const stored = await t.run(async (ctx) => await ctx.db.get(begun.run._id));
		if (!stored) throw new Error("missing embedding run");
		expect(stored.sourceMarkdown).toBeUndefined();
		expect(getDocumentSize(stored)).toBeLessThan(1_048_576);
		for (const [kind, durableOutput] of [
			["transform", "😀".repeat(4_096)],
			[
				"review",
				JSON.stringify({
					commentsPlaced: 100,
					commentsTotal: 100,
					commentsDropped: 0,
					editsPlaced: 100,
					editsTotal: 100,
					editsDropped: 0,
					branchId: "b".repeat(32),
				}),
			],
		] as const) {
			const durable = await t.mutation(internal.ai.runs.begin, {
				...request,
				requestId: `maximum-${kind}`,
				kind,
				requestHash: kind.padEnd(64, "x"),
			});
			await t.mutation(internal.ai.runs.markProviderStarted, {
				runId: durable.run._id,
				userId: USER,
				keySource: "house",
				expectedSourceMarkdown: source,
			});
			await t.mutation(internal.ai.runs.succeed, {
				runId: durable.run._id,
				userId: USER,
				output: durableOutput,
				expectedSourceMarkdown: source,
				usage: {
					promptTokens: 1,
					completionTokens: 1,
					reasoningTokens: 0,
					costMicros: 1,
					latencyMs: 1,
				},
			});
			const durableStored = await t.run(
				async (ctx) => await ctx.db.get(durable.run._id),
			);
			if (!durableStored) throw new Error(`missing ${kind} run`);
			expect(durableStored.sourceMarkdown).toBe(source);
			expect(getDocumentSize(durableStored)).toBeLessThan(1_048_576);
		}
		await expect(
			t.mutation(internal.ai.runs.begin, request),
		).resolves.toMatchObject({ replay: true, run: { output } });
		await t.run(async (ctx) => {
			await ctx.db.patch(documentId, { markdown: `${source}y` });
		});
		await expect(t.mutation(internal.ai.runs.begin, request)).rejects.toThrow(
			"draft changed",
		);
	});

	it.each([
		["transform", { acknowledged: false, errorCode: "ai_text_too_long" }],
		["review", { acknowledged: true }],
		["lab", { acknowledged: true }],
	] as const)("answers a failed %s so that no tab applies half of it", async (kind, answer) => {
		const t = convexTest(schema, modules);
		const { runId } = await seedRun(t);
		await t.run((ctx) =>
			ctx.db.patch(runId, {
				kind,
				status: "failed",
				errorCode: "ai_text_too_long",
			}),
		);
		const run = await t.run((ctx) => ctx.db.get(runId));
		const acknowledge = () =>
			t.withIdentity({ subject: USER }).mutation(api.ai.runs.acknowledge, {
				requestId: run?.requestId ?? "",
			});
		await expect(acknowledge()).resolves.toEqual({
			...answer,
			status: "failed",
		});
		await expect(acknowledge()).resolves.toMatchObject({ acknowledged: true });
	});

	it("serializes random ids across tabs and keeps failed acknowledgement locked", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const { documentId, runId } = await seedRun(t, "reserved");
		const run = await t.run(async (ctx) => await ctx.db.get(runId));
		if (!run) throw new Error("missing seeded run");
		const owner = t.withIdentity({ subject: USER });
		await expect(
			owner.mutation(api.ai.runs.acknowledge, { requestId: run.requestId }),
		).resolves.toEqual({ acknowledged: false });
		const begin = (requestId: string) =>
			t.mutation(internal.ai.runs.begin, {
				userId: USER,
				requestId,
				kind: "transform" as const,
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				expectedSourceMarkdown: "source",
				requestHash: requestId.padEnd(64, "x"),
				model: "model",
			});
		await expect(begin("other-tab-before-cancel")).rejects.toThrow(
			"earlier AI request",
		);

		await owner.mutation(api.ai.runs.cancel, { requestId: run.requestId });
		const outcomes = await Promise.allSettled([
			begin("tab-one"),
			begin("tab-two"),
		]);
		expect(
			outcomes.filter((result) => result.status === "fulfilled"),
		).toHaveLength(1);
		expect(
			outcomes.filter((result) => result.status === "rejected"),
		).toHaveLength(1);
	});

	it("recovers reloadable runs and rejects stale-source recovery", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedRun(t, "reserved");
		const owner = t.withIdentity({ subject: USER });
		for (const status of [
			"reserved",
			"provider_started",
			"outcome_unknown",
			"succeeded",
		] as const) {
			await t.run(async (ctx) => {
				await ctx.db.patch(runId, {
					status,
					output: status === "succeeded" ? "result" : undefined,
					applicable: status === "succeeded" ? true : undefined,
					updatedAt: Date.now(),
				});
			});
			await expect(
				owner.query(api.ai.runs.latestRecoverable, {
					documentId,
					kind: "transform",
				}),
			).resolves.toMatchObject({ status });
		}

		await t.run(async (ctx) => {
			await ctx.db.patch(documentId, { currentNodeId: "changed" });
		});
		await expect(
			owner.query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).resolves.toBeNull();
	});

	it("hides blocked shares before bounded cleanup finishes", async () => {
		const t = convexTest(schema, modules);
		const { documentId } = await seedRun(t);
		await t.run(async (ctx) => {
			await ctx.db.insert("userBlocks", {
				blockerUserId: USER,
				blockedUserId: "reviewer",
				createdAt: 1,
			});
			for (let index = 0; index < 130; index += 1) {
				await ctx.db.insert("documentShares", {
					documentId,
					ownerUserId: USER,
					granteeEmail: "reviewer@example.com",
					granteeUserId: "reviewer",
					role: "commenter",
					createdAt: index + 1,
				});
			}
		});
		const reviewer = t.withIdentity({
			subject: "reviewer",
			email: "reviewer@example.com",
		});
		await expect(
			reviewer.query(api.review.listSharedWithMe, {}),
		).resolves.toEqual([]);
		await expect(
			reviewer.query(api.review.documentShareState, { documentId }),
		).resolves.toBeNull();
		const first = await t.mutation(internal.review.cleanupBlockedShares, {
			blockerUserId: USER,
			blockedUserId: "reviewer",
		});
		expect(first).toEqual({ revoked: 128, complete: false });
	});

	it("refuses same-head draft drift at reservation and provider start", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedRun(t, "reserved");
		await t.run(async (ctx) => {
			await ctx.db.patch(documentId, { markdown: "changed draft" });
		});
		await expect(
			t.mutation(internal.ai.runs.begin, {
				userId: USER,
				requestId: crypto.randomUUID(),
				kind: "transform",
				documentId,
				sourceNodeId: "source",
				sourceHash: "a".repeat(64),
				expectedSourceMarkdown: "source",
				requestHash: "c".repeat(64),
				model: "model",
			}),
		).rejects.toThrow("draft changed");
		await expect(
			t.mutation(internal.ai.runs.markProviderStarted, {
				runId,
				userId: USER,
				keySource: "house",
				expectedSourceMarkdown: "source",
			}),
		).rejects.toThrow("draft changed");
		const run = await t.run(async (ctx) => await ctx.db.get(runId));
		expect(run?.status).toBe("reserved");
	});

	it("applies review comments and a branch atomically at the reserved head", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedReviewRun(t);
		const result = await t.mutation(internal.review.applyAiReview, {
			runId,
			userId: USER,
			documentId,
			sourceNodeId: "source",
			sourceText: "source",
			comments: [
				{
					anchor: { quote: "source", prefix: "", suffix: "", offsetHint: 0 },
					body: "Clarify this.",
				},
			],
			commentsTotal: 1,
			branchMarkdown: "clear source",
			editsApplied: 1,
			editsTotal: 1,
		});
		expect(result.commentsPlaced).toBe(1);
		expect(result.branchId).not.toBeNull();
		const rows = await t.run(async (ctx) => ({
			comments: await ctx.db
				.query("comments")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
			branches: await ctx.db
				.query("reviewBranches")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
		}));
		expect(rows.comments).toHaveLength(1);
		expect(rows.branches).toHaveLength(1);
	});

	it("places the comments that fit and drops the ones that are too long", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedReviewRun(t);
		const anchor = { quote: "source", prefix: "", suffix: "", offsetHint: 0 };
		const result = await t.mutation(internal.review.applyAiReview, {
			runId,
			userId: USER,
			documentId,
			sourceNodeId: "source",
			sourceText: "source",
			comments: [
				{ anchor, body: "x".repeat(20_001) },
				{ anchor, body: "Clarify this." },
			],
			commentsTotal: 2,
			editsApplied: 0,
			editsTotal: 0,
		});
		expect(result).toMatchObject({ commentsPlaced: 1, commentsDropped: 1 });
	});

	it("does not apply an old review after consent is revoked and reaccepted", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedReviewRun(t);
		await t.run(async (ctx) => {
			const consent = await ctx.db.query("aiConsents").unique();
			if (consent) await ctx.db.delete(consent._id);
			await ctx.db.insert("aiConsents", {
				userId: USER,
				version: 1,
				acceptedAt: 10,
			});
		});
		await expect(
			t.mutation(internal.review.applyAiReview, {
				runId,
				userId: USER,
				documentId,
				sourceNodeId: "source",
				sourceText: "source",
				comments: [
					{
						anchor: {
							quote: "source",
							prefix: "",
							suffix: "",
							offsetHint: 0,
						},
						body: "Do not write",
					},
				],
				commentsTotal: 1,
				branchMarkdown: "changed source",
				editsApplied: 1,
				editsTotal: 1,
			}),
		).resolves.toMatchObject({ applicable: false, branchId: null });
		const stored = await t.run(async (ctx) => ({
			comments: await ctx.db.query("comments").collect(),
			branches: await ctx.db.query("reviewBranches").collect(),
			run: await ctx.db.get(runId),
			usage: await ctx.db
				.query("aiUsage")
				.withIndex("by_run", (q) => q.eq("runId", runId))
				.collect(),
		}));
		expect(stored.comments).toEqual([]);
		expect(stored.branches).toEqual([]);
		expect(stored.run).toMatchObject({
			status: "succeeded",
			applicable: false,
			errorCode: "ai_consent_required",
		});
		expect(stored.usage).toHaveLength(1);
	});

	it("atomically applies once and replays without duplicate review writes", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedReviewRun(t);
		const args = {
			runId,
			userId: USER,
			documentId,
			sourceNodeId: "source",
			sourceText: "source",
			comments: [
				{
					anchor: {
						quote: "source",
						prefix: "",
						suffix: "",
						offsetHint: 0,
					},
					body: "Clarify once",
				},
			],
			commentsTotal: 1,
			branchMarkdown: "clear source",
			editsApplied: 1,
			editsTotal: 1,
		};
		const first = await t.mutation(internal.review.applyAiReview, args);
		await t.run(async (ctx) => {
			const consent = await ctx.db.query("aiConsents").unique();
			if (consent) await ctx.db.delete(consent._id);
		});
		const replay = await t.mutation(internal.review.applyAiReview, args);
		expect(replay).toEqual(first);
		const stored = await t.run(async (ctx) => ({
			comments: await ctx.db.query("comments").collect(),
			branches: await ctx.db.query("reviewBranches").collect(),
			run: await ctx.db.get(runId),
		}));
		expect(stored.comments).toHaveLength(1);
		expect(stored.branches).toHaveLength(1);
		expect(stored.run).toMatchObject({
			status: "succeeded",
			applicable: true,
		});
	});

	it("preflights the exact multibyte AI branch row around the Convex limit", async () => {
		const maximumEmojiCount = (documentId: string) => {
			let low = 0;
			let high = 240_000;
			while (low < high) {
				const middle = Math.ceil((low + high) / 2);
				const branchMarkdown = "😀".repeat(middle);
				const size = getDocumentSize({
					documentId,
					nodeId: "00000000-0000-4000-8000-000000000000",
					parentNodeId: "source",
					patch: JSON.stringify({
						from: 0,
						to: 6,
						insert: branchMarkdown,
					}),
					snapshot: branchMarkdown,
					selection: null,
					origin: "ai:review:z-ai/glm-5.2",
					createdAt: 1,
				});
				if (size <= 1_048_576) low = middle;
				else high = middle - 1;
			}
			return low;
		};
		for (const delta of [0, 1] as const) {
			const t = convexTest(schema, modules);
			const { documentId, runId } = await seedReviewRun(t);
			const branchMarkdown = "😀".repeat(maximumEmojiCount(documentId) + delta);
			const result = await t.mutation(internal.review.applyAiReview, {
				runId,
				userId: USER,
				documentId,
				sourceNodeId: "source",
				sourceText: "source",
				comments: [],
				commentsTotal: 0,
				branchMarkdown,
				editsApplied: 1,
				editsTotal: 1,
			});
			expect(result.applicable).toBe(delta === 0);
			const stored = await t.run(async (ctx) => ({
				nodes: await ctx.db
					.query("docNodes")
					.withIndex("by_document", (q) => q.eq("documentId", documentId))
					.collect(),
				run: await ctx.db.get(runId),
			}));
			expect(stored.nodes).toHaveLength(delta === 0 ? 2 : 1);
			if (delta === 0) {
				const branchNode = stored.nodes[1];
				if (!branchNode) throw new Error("missing branch node");
				expect(getDocumentSize(branchNode)).toBeLessThanOrEqual(1_048_576);
			} else {
				expect(stored.run).toMatchObject({
					status: "succeeded",
					applicable: false,
					errorCode: "output_too_large",
				});
			}
		}
	});

	it("preflights legacy AI branch rows before replacing the open branch", async () => {
		const t = convexTest(schema, modules);
		const { documentId } = await seedRun(t);
		const owner = t.withIdentity({ subject: USER });
		const first = await owner.mutation(api.review.aiSuggestBranch, {
			documentId,
			branchMarkdown: "small branch",
		});
		await expect(
			owner.mutation(api.review.aiSuggestBranch, {
				documentId,
				branchMarkdown: "x".repeat(600_000),
			}),
		).rejects.toThrow("~1 MiB size limit");
		await expect(
			t.run(async (ctx) => await ctx.db.get(first.branchId)),
		).resolves.toMatchObject({ status: "open" });
	});

	it("rejects an AI review branch above the UTF-8 byte ceiling", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedReviewRun(t);
		await expect(
			t.mutation(internal.review.applyAiReview, {
				runId,
				userId: USER,
				documentId,
				sourceNodeId: "source",
				sourceText: "source",
				comments: [],
				commentsTotal: 0,
				branchMarkdown: "😀".repeat(240_000),
				editsApplied: 1,
				editsTotal: 1,
			}),
		).resolves.toMatchObject({ applicable: false });
	});

	it("refuses review writes after source, share, or deletion drift", async () => {
		for (const boundary of ["head", "share", "delete"] as const) {
			const t = convexTest(schema, modules);
			const { documentId, runId } = await seedReviewRun(t);
			await t.run(async (ctx) => {
				if (boundary === "head") {
					await ctx.db.patch(documentId, { currentNodeId: "later" });
				} else if (boundary === "share") {
					await ctx.db.insert("documentShares", {
						documentId,
						ownerUserId: USER,
						granteeEmail: "reviewer@example.com",
						role: "commenter",
						createdAt: 1,
					});
				} else {
					await ctx.db.insert("aiDocumentDeletions", {
						documentId,
						userId: USER,
						createdAt: 1,
						updatedAt: 1,
					});
				}
			});
			await expect(
				t.mutation(internal.review.applyAiReview, {
					runId,
					userId: USER,
					documentId,
					sourceNodeId: "source",
					sourceText: "source",
					comments: [
						{
							anchor: {
								quote: "source",
								prefix: "",
								suffix: "",
								offsetHint: 0,
							},
							body: "No write",
						},
					],
					commentsTotal: 1,
					branchMarkdown: "changed",
					editsApplied: 1,
					editsTotal: 1,
				}),
			).resolves.toMatchObject({ applicable: false });
			const counts = await t.run(async (ctx) => ({
				comments: (await ctx.db.query("comments").collect()).length,
				branches: (await ctx.db.query("reviewBranches").collect()).length,
			}));
			expect(counts).toEqual({ comments: 0, branches: 0 });
		}
	});

	it("keeps provider network uncertainty non-terminal and non-cancellable", async () => {
		const t = convexTest(schema, modules);
		const { runId } = await seedRun(t);
		await t.mutation(internal.ai.runs.finishError, {
			runId,
			userId: USER,
			errorCode: "network_error",
			outcomeUnknown: true,
		});
		const run = await t.run(async (ctx) => await ctx.db.get(runId));
		expect(run?.status).toBe("outcome_unknown");
		const cancelled = await t
			.withIdentity({ subject: USER })
			.mutation(api.ai.runs.cancel, { requestId: run?.requestId ?? "" });
		expect(cancelled).toEqual({ cancelled: false, reason: "outcome_unknown" });
	});

	it("settles known setup failure while still reserved", async () => {
		const t = convexTest(schema, modules);
		const { runId } = await seedRun(t, "reserved");
		await t.mutation(internal.ai.runs.finishError, {
			runId,
			userId: USER,
			errorCode: "ai_credential_required",
			outcomeUnknown: false,
		});
		const run = await t.run(async (ctx) => await ctx.db.get(runId));
		expect(run?.status).toBe("failed");
	});

	it("makes a partially billed multi-call run non-retryable", async () => {
		const t = convexTest(schema, modules);
		const { runId } = await seedRun(t);
		for (const callIndex of [0, 1]) {
			await t.mutation(internal.ai.runs.recordUsage, {
				runId,
				userId: USER,
				callIndex,
				usage: {
					promptTokens: 10 + callIndex,
					completionTokens: 2,
					reasoningTokens: 0,
					costMicros: 20 + callIndex,
					latencyMs: 5,
				},
			});
		}
		await t.mutation(internal.ai.runs.finishError, {
			runId,
			userId: USER,
			errorCode: "ai_provider_rejected",
			outcomeUnknown: false,
		});
		const snapshot = await t.run(async (ctx) => ({
			run: await ctx.db.get(runId),
			usage: await ctx.db
				.query("aiUsage")
				.withIndex("by_run", (q) => q.eq("runId", runId))
				.collect(),
		}));
		expect(snapshot.run?.status).toBe("outcome_unknown");
		expect(snapshot.usage.map((row) => row.callIndex)).toEqual([0, 1]);
		expect(snapshot.usage.map((row) => row.costMicros)).toEqual([20, 21]);
	});

	it("records charged usage before refusing a stale result", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedRun(t);
		await t.run(
			async (ctx) => await ctx.db.patch(documentId, { currentNodeId: "later" }),
		);
		const result = await t.mutation(internal.ai.runs.succeed, {
			runId,
			userId: USER,
			output: "result",
			expectedSourceMarkdown: "source",
			usage: {
				promptTokens: 10,
				completionTokens: 2,
				reasoningTokens: 1,
				costMicros: 42,
				latencyMs: 100,
			},
		});
		expect(result.applicable).toBe(false);
		const snapshot = await t.run(async (ctx) => ({
			run: await ctx.db.get(runId),
			usage: await ctx.db
				.query("aiUsage")
				.withIndex("by_run", (q) => q.eq("runId", runId))
				.collect(),
		}));
		expect(snapshot.run?.status).toBe("succeeded");
		expect(snapshot.usage).toHaveLength(1);
		expect(snapshot.usage[0]?.costMicros).toBe(42);
	});

	it("settles charged work but refuses application after account deletion starts", async () => {
		const t = convexTest(schema, modules);
		const { runId } = await seedRun(t);
		await t.run(async (ctx) => {
			await ctx.db.insert("accountDeletions", {
				userId: USER,
				startedAt: 2,
				updatedAt: 2,
				phase: "rows",
			});
		});
		const result = await settleRun(t, runId);
		expect(result.applicable).toBe(false);
		expect(
			await t.run(
				async (ctx) =>
					await ctx.db
						.query("aiUsage")
						.withIndex("by_run", (q) => q.eq("runId", runId))
						.unique(),
			),
		).not.toBeNull();
	});

	it("settles charged work but refuses application after consent revocation", async () => {
		const t = convexTest(schema, modules);
		const { runId } = await seedRun(t);
		await t.run(async (ctx) => {
			const consent = await ctx.db
				.query("aiConsents")
				.withIndex("by_user", (q) => q.eq("userId", USER))
				.unique();
			if (consent) await ctx.db.delete(consent._id);
		});
		const result = await settleRun(t, runId);
		expect(result.applicable).toBe(false);
		expect(
			await t.run(
				async (ctx) =>
					await ctx.db
						.query("aiUsage")
						.withIndex("by_run", (q) => q.eq("runId", runId))
						.unique(),
			),
		).not.toBeNull();
	});

	it("refuses same-head draft drift after recording provider usage", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedRun(t);
		await t.run(
			async (ctx) =>
				await ctx.db.patch(documentId, { markdown: "draft changed" }),
		);
		const result = await t.mutation(internal.ai.runs.succeed, {
			runId,
			userId: USER,
			output: "result",
			expectedSourceMarkdown: "source",
			usage: {
				promptTokens: 1,
				completionTokens: 1,
				reasoningTokens: 0,
				costMicros: 3,
				latencyMs: 1,
			},
		});
		expect(result.applicable).toBe(false);
		expect(
			await t.run(
				async (ctx) =>
					await ctx.db
						.query("aiUsage")
						.withIndex("by_run", (q) => q.eq("runId", runId))
						.unique(),
			),
		).not.toBeNull();
	});

	it("refuses same-head draft drift for review and vector persistence", async () => {
		const t = convexTest(schema, modules);
		const { documentId, runId } = await seedReviewRun(t);
		await t.run(
			async (ctx) =>
				await ctx.db.patch(documentId, { markdown: "draft changed" }),
		);
		await expect(
			t.mutation(internal.review.applyAiReview, {
				runId,
				userId: USER,
				documentId,
				sourceNodeId: "source",
				sourceText: "source",
				comments: [
					{
						anchor: { quote: "source", prefix: "", suffix: "", offsetHint: 0 },
						body: "No",
					},
				],
				commentsTotal: 1,
				editsApplied: 0,
				editsTotal: 0,
			}),
		).resolves.toMatchObject({ applicable: false });
		await expect(
			t.withIdentity({ subject: USER }).mutation(api.embeddings.replaceChunks, {
				documentId,
				embeddedNodeId: "source",
				expectedMarkdown: "source",
				chunks: [],
			}),
		).rejects.toThrow("draft changed");
	});

	it("drains deletion ledgers in bounded idempotent batches", async () => {
		const t = convexTest(schema, modules);
		const { documentId } = await seedRun(t);
		await t.run(async (ctx) => {
			await ctx.db.insert("aiDocumentDeletions", {
				documentId,
				userId: USER,
				createdAt: 1,
				updatedAt: 1,
			});
			for (let index = 0; index < 130; index += 1) {
				const runId = await ctx.db.insert("aiRuns", {
					userId: USER,
					requestId: `cleanup-${index}`,
					kind: "embed",
					documentId,
					sourceNodeId: "source",
					sourceHash: "a".repeat(64),
					requestHash: `hash-${index}`,
					model: "model",
					status: "succeeded",
					keySource: "house",
					createdAt: index + 2,
					updatedAt: index + 2,
				});
				await ctx.db.insert("aiUsage", {
					userId: USER,
					runId,
					kind: "embed",
					model: "model",
					promptTokens: 1,
					completionTokens: 0,
					reasoningTokens: 0,
					costMicros: 1,
					keySource: "house",
					latencyMs: 1,
					documentId,
					createdAt: index + 2,
				});
			}
		});
		const first = await t.mutation(internal.ai.runs.cleanupDeletedDocument, {
			documentId,
		});
		expect(first).toEqual({ done: false, deleted: 64 });
		let result = first;
		for (let attempt = 0; attempt < 10 && !result.done; attempt += 1) {
			result = await t.mutation(internal.ai.runs.cleanupDeletedDocument, {
				documentId,
			});
		}
		expect(result.done).toBe(true);
		const remaining = await t.run(async (ctx) => ({
			usage: await ctx.db
				.query("aiUsage")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
			runs: await ctx.db
				.query("aiRuns")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
			job: await ctx.db
				.query("aiDocumentDeletions")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.unique(),
		}));
		expect(remaining).toEqual({ usage: [], runs: [], job: null });
		await expect(
			t.mutation(internal.ai.runs.cleanupDeletedDocument, { documentId }),
		).resolves.toEqual({ done: true, deleted: 0 });
	});
});
