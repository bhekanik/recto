import type { GenericMutationCtx, GenericQueryCtx } from "convex/server";
import { ConvexError, v } from "convex/values";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import {
	internalMutation,
	internalQuery,
	mutation,
	query,
} from "../_generated/server";
import { findTombstone } from "../accountGuard";
import {
	cleanupDocumentBatch,
	startDocumentCleanup as enqueueDocumentCleanup,
} from "../documentCleanup";
import { requireOwnedDocument, requireUserId } from "../documents";
import { hasReadRoom } from "../readRoom";
import { AI_CONSENT_VERSION } from "./consent";
import { aiError, errorCode, errorMessage } from "./errors";
import { AI_RUN_LIFETIME_MS, aiRateLimiter } from "./limits";

type MutationCtx = GenericMutationCtx<DataModel>;
type QueryCtx = GenericQueryCtx<DataModel>;

const kindValidator = v.union(
	v.literal("transform"),
	v.literal("review"),
	v.literal("lab"),
	v.literal("embed"),
);
const keySourceValidator = v.union(v.literal("byok"), v.literal("house"));
const RECENT_RUNS = 32;
const RECENT_RUNS_RESERVE = 6 * 1024 * 1024;
type DurableRunKind = "transform" | "review" | "lab";

function isDurableRunKind(
	kind: "transform" | "review" | "lab" | "embed",
): kind is DurableRunKind {
	return kind !== "embed";
}

function isUnsettledRun(run: Doc<"aiRuns">): boolean {
	return (
		run.status === "reserved" ||
		run.status === "provider_started" ||
		run.status === "outcome_unknown"
	);
}

function mayStillSettle(run: Doc<"aiRuns">): boolean {
	return (
		isUnsettledRun(run) &&
		run.acknowledgedAt === undefined &&
		Date.now() - (run.providerStartedAt ?? run.updatedAt) < AI_RUN_LIFETIME_MS
	);
}

function isRecoverableRun(run: Doc<"aiRuns">): boolean {
	return (
		mayStillSettle(run) ||
		(run.acknowledgedAt === undefined &&
			run.status === "succeeded" &&
			run.applicable === true)
	);
}

async function markReleased(
	ctx: MutationCtx,
	run: Doc<"aiRuns">,
): Promise<void> {
	const now = Date.now();
	await ctx.db.patch(
		run._id,
		run.status === "reserved"
			? { status: "cancelled", completedAt: now, acknowledgedAt: now }
			: { acknowledgedAt: now },
	);
}

async function removeUnrecoverableActiveRun(
	ctx: MutationCtx,
	active: Doc<"aiActiveRuns">,
): Promise<void> {
	const run = await ctx.db.get(active.runId);
	if (run && isUnsettledRun(run)) await markReleased(ctx, run);
	await ctx.db.delete(active._id);
}

async function activeRunRow(
	ctx: QueryCtx | MutationCtx,
	args: {
		userId: string;
		documentId: Id<"documents">;
		kind: DurableRunKind;
		sourceNodeId: string;
	},
) {
	return await ctx.db
		.query("aiActiveRuns")
		.withIndex("by_user_document_kind_source", (q) =>
			q
				.eq("userId", args.userId)
				.eq("documentId", args.documentId)
				.eq("kind", args.kind)
				.eq("sourceNodeId", args.sourceNodeId),
		)
		.unique();
}

async function clearActiveRun(
	ctx: MutationCtx,
	run: Pick<
		Doc<"aiRuns">,
		"_id" | "userId" | "documentId" | "kind" | "sourceNodeId"
	>,
): Promise<void> {
	const { kind } = run;
	if (!isDurableRunKind(kind)) return;
	const active = await activeRunRow(ctx, { ...run, kind });
	if (active?.runId === run._id) await ctx.db.delete(active._id);
}

async function reserveActiveRun(
	ctx: MutationCtx,
	run: Pick<
		Doc<"aiRuns">,
		"_id" | "userId" | "documentId" | "kind" | "sourceNodeId"
	>,
): Promise<void> {
	const { kind } = run;
	if (!isDurableRunKind(kind)) return;
	const active = await activeRunRow(ctx, { ...run, kind });
	if (active) {
		if (active.runId !== run._id) {
			aiError(
				"request_in_progress",
				"Resolve the earlier AI request before starting another.",
			);
		}
		await ctx.db.patch(active._id, { updatedAt: Date.now() });
		return;
	}
	await ctx.db.insert("aiActiveRuns", {
		userId: run.userId,
		documentId: run.documentId,
		kind,
		runId: run._id,
		sourceNodeId: run.sourceNodeId,
		updatedAt: Date.now(),
	});
}

async function recoverableActiveRun(
	ctx: QueryCtx | MutationCtx,
	active: Doc<"aiActiveRuns"> | null,
	args: {
		userId: string;
		documentId: Id<"documents">;
		kind: DurableRunKind;
		sourceNodeId: string;
	},
): Promise<Doc<"aiRuns"> | null> {
	if (!active) return null;
	const run = await ctx.db.get(active.runId);
	if (
		!run ||
		run.userId !== args.userId ||
		run.documentId !== args.documentId ||
		run.kind !== args.kind ||
		run.sourceNodeId !== args.sourceNodeId ||
		!isRecoverableRun(run) ||
		(run.status === "succeeded" && !(await runApplicableNow(ctx, run)))
	) {
		return null;
	}
	return run;
}

async function hasCurrentConsent(
	ctx: QueryCtx | MutationCtx,
	userId: string,
): Promise<boolean> {
	const consent = await ctx.db
		.query("aiConsents")
		.withIndex("by_user", (q) => q.eq("userId", userId))
		.unique();
	return consent?.version === AI_CONSENT_VERSION;
}

function consentAppliesToRun(
	run: Doc<"aiRuns">,
	consent: Doc<"aiConsents"> | null,
): boolean {
	if (consent?.version !== AI_CONSENT_VERSION) return false;
	if (run.consentAcceptedAt !== undefined) {
		return consent.acceptedAt === run.consentAcceptedAt;
	}
	return consent.acceptedAt <= (run.providerStartedAt ?? run.createdAt);
}

async function runConsentAppliesNow(
	ctx: QueryCtx | MutationCtx,
	run: Doc<"aiRuns">,
): Promise<boolean> {
	const consent = await ctx.db
		.query("aiConsents")
		.withIndex("by_user", (q) => q.eq("userId", run.userId))
		.unique();
	return consentAppliesToRun(run, consent);
}

async function runApplicableNow(
	ctx: QueryCtx | MutationCtx,
	run: Doc<"aiRuns">,
): Promise<boolean> {
	if (run.applicable !== true || run.sourceMarkdown === undefined) return false;
	const [deletion, tombstone, consent, document, share, sourceNode] =
		await Promise.all([
			ctx.db
				.query("aiDocumentDeletions")
				.withIndex("by_document", (q) => q.eq("documentId", run.documentId))
				.unique(),
			findTombstone(ctx, run.userId),
			ctx.db
				.query("aiConsents")
				.withIndex("by_user", (q) => q.eq("userId", run.userId))
				.unique(),
			ctx.db.get(run.documentId),
			ctx.db
				.query("documentShares")
				.withIndex("by_document", (q) => q.eq("documentId", run.documentId))
				.first(),
			ctx.db
				.query("docNodes")
				.withIndex("by_document_node", (q) =>
					q.eq("documentId", run.documentId).eq("nodeId", run.sourceNodeId),
				)
				.unique(),
		]);
	return (
		!deletion &&
		!tombstone &&
		consentAppliesToRun(run, consent) &&
		!share &&
		document?.userId === run.userId &&
		document.currentNodeId === run.sourceNodeId &&
		document.markdown === run.sourceMarkdown &&
		sourceNode !== null
	);
}

function isSpentEmbed(run: Doc<"aiRuns">): boolean {
	return (
		run.kind === "embed" &&
		run.status === "succeeded" &&
		run.output === undefined
	);
}

async function newestAttempt(
	ctx: MutationCtx,
	args: Pick<
		Doc<"aiRuns">,
		"userId" | "requestId" | "requestHash" | "documentId" | "kind"
	>,
): Promise<{ requestId: string; existing: Doc<"aiRuns"> | null }> {
	let newest: Doc<"aiRuns"> | null = null;
	for (let attempt = 1; ; attempt += 1) {
		const requestId =
			attempt === 1 ? args.requestId : `${args.requestId}#${attempt}`;
		const run = await ctx.db
			.query("aiRuns")
			.withIndex("by_user_request", (q) =>
				q.eq("userId", args.userId).eq("requestId", requestId),
			)
			.unique();
		if (!run) {
			return newest &&
				!isSpentEmbed(newest) &&
				(newest.status === "reserved" ||
					!isUnsettledRun(newest) ||
					mayStillSettle(newest))
				? { requestId: newest.requestId, existing: newest }
				: { requestId, existing: null };
		}
		if (
			run.requestHash !== args.requestHash ||
			run.documentId !== args.documentId ||
			run.kind !== args.kind
		) {
			aiError(
				"request_conflict",
				"This request id was already used for different input.",
			);
		}
		if (run.kind !== "embed") return { requestId, existing: run };
		newest = run;
	}
}

async function* recentRuns(
	ctx: QueryCtx | MutationCtx,
	args: {
		userId: string;
		documentId: Id<"documents">;
		kind: DurableRunKind;
		sourceNodeId: string;
	},
): AsyncGenerator<Doc<"aiRuns">> {
	let left = RECENT_RUNS;
	for await (const run of ctx.db
		.query("aiRuns")
		.withIndex("by_user_document_kind_source_updated", (q) =>
			q
				.eq("userId", args.userId)
				.eq("documentId", args.documentId)
				.eq("kind", args.kind)
				.eq("sourceNodeId", args.sourceNodeId),
		)
		.order("desc")) {
		yield run;
		left -= 1;
		if (left === 0 || !(await hasReadRoom(ctx, RECENT_RUNS_RESERVE))) return;
	}
}

async function claimSource(
	ctx: MutationCtx,
	args: {
		userId: string;
		documentId: Id<"documents">;
		kind: DurableRunKind;
		sourceNodeId: string;
	},
): Promise<void> {
	const refuse = () =>
		aiError(
			"request_in_progress",
			"Resolve the earlier AI request before starting another.",
		);
	const active = await activeRunRow(ctx, args);
	if (await recoverableActiveRun(ctx, active, args)) refuse();
	if (active) await removeUnrecoverableActiveRun(ctx, active);
	for await (const run of recentRuns(ctx, args)) {
		if (
			isRecoverableRun(run) &&
			(run.status !== "succeeded" || (await runApplicableNow(ctx, run)))
		) {
			refuse();
		}
		if (isUnsettledRun(run) && run.acknowledgedAt === undefined) {
			await markReleased(ctx, run);
		}
	}
}

async function assertWriterPermits(
	ctx: QueryCtx | MutationCtx,
	args: { userId: string; documentId: Id<"documents"> },
): Promise<Doc<"documents">> {
	if (await findTombstone(ctx, args.userId)) {
		aiError("account_deletion_in_progress", "Account deletion is in progress.");
	}
	const deletion = await ctx.db
		.query("aiDocumentDeletions")
		.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
		.unique();
	if (deletion) aiError("document_not_found", "Document not found");
	const document = await ctx.db.get(args.documentId);
	if (!document || document.userId !== args.userId) {
		aiError("document_not_found", "Document not found");
	}
	const share = await ctx.db
		.query("documentShares")
		.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
		.first();
	if (share) {
		aiError("document_shared", "AI is disabled on shared documents");
	}
	if (!(await hasCurrentConsent(ctx, args.userId))) {
		aiError(
			"ai_consent_required",
			"Accept the current AI consent notice first.",
		);
	}
	return document;
}

async function assertRunBoundary(
	ctx: QueryCtx | MutationCtx,
	args: {
		userId: string;
		documentId: Id<"documents">;
		sourceNodeId: string;
		expectedSourceMarkdown?: string;
	},
): Promise<Doc<"documents">> {
	const document = await assertWriterPermits(ctx, args);
	if (document.currentNodeId !== args.sourceNodeId) {
		aiError(
			"document_changed",
			"The document changed before the request finished.",
		);
	}
	if (
		args.expectedSourceMarkdown !== undefined &&
		document.markdown !== args.expectedSourceMarkdown
	) {
		aiError(
			"document_changed",
			"The draft changed before the request finished.",
		);
	}
	const sourceNode = await ctx.db
		.query("docNodes")
		.withIndex("by_document_node", (q) =>
			q.eq("documentId", args.documentId).eq("nodeId", args.sourceNodeId),
		)
		.unique();
	if (!sourceNode)
		aiError("document_changed", "The source history node no longer exists.");
	return document;
}

export const begin = internalMutation({
	args: {
		userId: v.string(),
		requestId: v.string(),
		kind: kindValidator,
		documentId: v.id("documents"),
		sourceNodeId: v.string(),
		sourceHash: v.string(),
		expectedSourceMarkdown: v.string(),
		requestHash: v.string(),
		model: v.string(),
		calls: v.optional(v.number()),
	},
	handler: async (ctx, args) => {
		await assertRunBoundary(ctx, args);
		const { requestId, existing } = await newestAttempt(ctx, args);
		if (existing) {
			const existingUsage = await ctx.db
				.query("aiUsage")
				.withIndex("by_run", (q) => q.eq("runId", existing._id))
				.first();
			if (
				existingUsage ||
				(existing.status !== "failed" &&
					existing.status !== "cancelled" &&
					!(existing.status === "reserved" && !mayStillSettle(existing)))
			) {
				if (existing.status === "succeeded") {
					const applicable =
						existing.applicable === true &&
						(existing.kind === "embed"
							? await runConsentAppliesNow(ctx, existing)
							: await runApplicableNow(ctx, existing));
					if (!applicable) {
						return {
							replay: true as const,
							run: {
								...existing,
								output: undefined,
								applicable: false as const,
							},
						};
					}
				}
				return { replay: true as const, run: existing };
			}
			await ctx.db.delete(existing._id);
		}
		const { kind } = args;
		if (isDurableRunKind(kind)) await claimSource(ctx, { ...args, kind });

		const limited = await aiRateLimiter.limit(ctx, "aiRequests", {
			key: args.userId,
			count: args.calls ?? 1,
		});
		if (!limited.ok) {
			throw new ConvexError({
				code: "ai_rate_limited",
				message: "Too many AI requests. Try again shortly.",
				retryAfter: limited.retryAfter,
			});
		}
		const now = Date.now();
		const { expectedSourceMarkdown, calls: _calls, ...runInput } = args;
		const runId = await ctx.db.insert("aiRuns", {
			...runInput,
			requestId,
			sourceMarkdown: isDurableRunKind(kind)
				? expectedSourceMarkdown
				: undefined,
			status: "reserved",
			createdAt: now,
			updatedAt: now,
		});
		const run = await ctx.db.get(runId);
		if (!run) throw new Error("AI run reservation disappeared");
		await reserveActiveRun(ctx, run);
		return { replay: false as const, run };
	},
});

export const markProviderStarted = internalMutation({
	args: {
		runId: v.id("aiRuns"),
		userId: v.string(),
		keySource: keySourceValidator,
		expectedSourceMarkdown: v.string(),
	},
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);
		if (!run || run.userId !== args.userId) return { started: false as const };
		if (run.status !== "reserved")
			return { started: false as const, status: run.status };
		await assertRunBoundary(ctx, {
			userId: run.userId,
			documentId: run.documentId,
			sourceNodeId: run.sourceNodeId,
			expectedSourceMarkdown: args.expectedSourceMarkdown,
		});
		const consent = await ctx.db
			.query("aiConsents")
			.withIndex("by_user", (q) => q.eq("userId", run.userId))
			.unique();
		if (consent?.version !== AI_CONSENT_VERSION) {
			aiError(
				"ai_consent_required",
				"Accept the current AI consent notice first.",
			);
		}
		const now = Date.now();
		await ctx.db.patch(run._id, {
			status: "provider_started",
			keySource: args.keySource,
			providerStartedAt: now,
			consentAcceptedAt: consent.acceptedAt,
			updatedAt: now,
		});
		return { started: true as const };
	},
});

export const authorizeNextCall = internalMutation({
	args: {
		runId: v.id("aiRuns"),
		userId: v.string(),
		expectedSourceMarkdown: v.string(),
		othersInFlight: v.optional(v.boolean()),
	},
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);
		if (
			!run ||
			run.userId !== args.userId ||
			run.status !== "provider_started" ||
			run.acknowledgedAt !== undefined
		) {
			return {
				authorized: false as const,
				code: "request_conflict",
				message: "The request was superseded.",
			};
		}
		try {
			await assertRunBoundary(ctx, {
				userId: run.userId,
				documentId: run.documentId,
				sourceNodeId: run.sourceNodeId,
				expectedSourceMarkdown: args.expectedSourceMarkdown,
			});
			if (!(await runConsentAppliesNow(ctx, run))) {
				aiError(
					"ai_consent_required",
					"Accept the current AI consent notice first.",
				);
			}
		} catch (error) {
			if (!(error instanceof ConvexError)) throw error;
			const code = errorCode(error);
			if (!args.othersInFlight) {
				const now = Date.now();
				await ctx.db.patch(run._id, {
					status: "failed",
					errorCode: code,
					completedAt: now,
					updatedAt: now,
				});
				await clearActiveRun(ctx, run);
			}
			return {
				authorized: false as const,
				code,
				message: errorMessage(error),
			};
		}
		return { authorized: true as const };
	},
});

const usageValidator = v.object({
	promptTokens: v.number(),
	completionTokens: v.number(),
	reasoningTokens: v.number(),
	costMicros: v.number(),
	latencyMs: v.number(),
	langsmithRunId: v.optional(v.string()),
});

export const recordUsage = internalMutation({
	args: {
		runId: v.id("aiRuns"),
		userId: v.string(),
		callIndex: v.number(),
		usage: usageValidator,
	},
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);
		if (
			!run ||
			run.userId !== args.userId ||
			(run.status !== "provider_started" && run.status !== "failed") ||
			!run.keySource
		)
			return { recorded: false as const };
		if (!Number.isInteger(args.callIndex) || args.callIndex < 0) {
			return { recorded: false as const };
		}
		const existing = (
			await ctx.db
				.query("aiUsage")
				.withIndex("by_run", (q) => q.eq("runId", run._id))
				.take(16)
		).find((row) => (row.callIndex ?? 0) === args.callIndex);
		if (!existing) {
			await ctx.db.insert("aiUsage", {
				userId: run.userId,
				runId: run._id,
				callIndex: args.callIndex,
				kind: run.kind,
				model: run.model,
				...args.usage,
				keySource: run.keySource,
				documentId: run.documentId,
				createdAt: Date.now(),
			});
		}
		return { recorded: true as const };
	},
});

export const succeed = internalMutation({
	args: {
		runId: v.id("aiRuns"),
		userId: v.string(),
		output: v.string(),
		expectedSourceMarkdown: v.string(),
		usage: usageValidator,
	},
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);
		if (!run || run.userId !== args.userId)
			return { committed: false as const };
		if (run.status === "succeeded")
			return {
				committed: true as const,
				replay: true as const,
				applicable: run.applicable === true,
			};
		if (run.status !== "provider_started" || !run.keySource) {
			return { committed: false as const };
		}
		const existingUsage = await ctx.db
			.query("aiUsage")
			.withIndex("by_run", (q) => q.eq("runId", run._id))
			.first();
		const now = Date.now();
		if (!existingUsage) {
			await ctx.db.insert("aiUsage", {
				userId: run.userId,
				runId: run._id,
				callIndex: 0,
				kind: run.kind,
				model: run.model,
				...args.usage,
				keySource: run.keySource,
				documentId: run.documentId,
				createdAt: now,
			});
		}
		const [deletion, tombstone, consent, document, share, sourceNode] =
			await Promise.all([
				ctx.db
					.query("aiDocumentDeletions")
					.withIndex("by_document", (q) => q.eq("documentId", run.documentId))
					.unique(),
				findTombstone(ctx, run.userId),
				ctx.db
					.query("aiConsents")
					.withIndex("by_user", (q) => q.eq("userId", run.userId))
					.unique(),
				ctx.db.get(run.documentId),
				ctx.db
					.query("documentShares")
					.withIndex("by_document", (q) => q.eq("documentId", run.documentId))
					.first(),
				ctx.db
					.query("docNodes")
					.withIndex("by_document_node", (q) =>
						q.eq("documentId", run.documentId).eq("nodeId", run.sourceNodeId),
					)
					.unique(),
			]);
		const applicable =
			run.acknowledgedAt === undefined &&
			!deletion &&
			!tombstone &&
			consentAppliesToRun(run, consent) &&
			!share &&
			document?.userId === run.userId &&
			document.currentNodeId === run.sourceNodeId &&
			document.markdown === args.expectedSourceMarkdown &&
			sourceNode !== null;
		await ctx.db.patch(run._id, {
			status: "succeeded",
			output: args.output,
			applicable,
			langsmithRunId: args.usage.langsmithRunId,
			completedAt: now,
			updatedAt: now,
		});
		if (!applicable) await clearActiveRun(ctx, run);
		return {
			committed: true as const,
			replay: false as const,
			applicable,
		};
	},
});

export const finishError = internalMutation({
	args: {
		runId: v.id("aiRuns"),
		userId: v.string(),
		errorCode: v.string(),
		outcomeUnknown: v.boolean(),
		refused: v.optional(v.boolean()),
	},
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);
		if (!run || run.userId !== args.userId) return;
		if (run.status === "succeeded" || run.status === "outcome_unknown") return;
		const recordedUsage = await ctx.db
			.query("aiUsage")
			.withIndex("by_run", (q) => q.eq("runId", run._id))
			.first();
		// Once the provider may have accepted work, aborts, timeouts and network
		// failures cannot be converted into a retry-safe terminal state.
		const status =
			run.status === "provider_started" &&
			(args.outcomeUnknown || (recordedUsage !== null && !args.refused))
				? "outcome_unknown"
				: "failed";
		const now = Date.now();
		await ctx.db.patch(run._id, {
			status,
			errorCode: args.errorCode,
			completedAt: now,
			updatedAt: now,
		});
		if (status === "failed") await clearActiveRun(ctx, run);
	},
});

export const getInternal = internalQuery({
	args: { runId: v.id("aiRuns") },
	handler: async (ctx, args) => await ctx.db.get(args.runId),
});

export const traceAllowed = internalQuery({
	args: { runId: v.id("aiRuns"), userId: v.string() },
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);
		if (!run || run.userId !== args.userId) return false;
		try {
			await assertWriterPermits(ctx, run);
		} catch (error) {
			if (error instanceof ConvexError) return false;
			throw error;
		}
		return await runConsentAppliesNow(ctx, run);
	},
});

export const sourceForRequest = internalQuery({
	args: {
		userId: v.string(),
		documentId: v.id("documents"),
		sourceNodeId: v.string(),
	},
	handler: async (ctx, args) => (await assertRunBoundary(ctx, args)).markdown,
});

export const normalizeDocumentId = internalQuery({
	args: { value: v.string() },
	handler: async (ctx, args) => ctx.db.normalizeId("documents", args.value),
});

export const normalizeReviewBranchId = internalQuery({
	args: { value: v.string() },
	handler: async (ctx, args) =>
		ctx.db.normalizeId("reviewBranches", args.value),
});

export const get = query({
	args: { requestId: v.string() },
	handler: async (ctx, args) => {
		const userId = await requireUserId(ctx);
		const run = await ctx.db
			.query("aiRuns")
			.withIndex("by_user_request", (q) =>
				q.eq("userId", userId).eq("requestId", args.requestId),
			)
			.unique();
		if (!run) return null;
		if (run.status === "succeeded" && !(await runApplicableNow(ctx, run))) {
			return { ...run, output: undefined, applicable: false as const };
		}
		return run;
	},
});

export const latestRecoverable = query({
	args: {
		documentId: v.id("documents"),
		kind: v.union(
			v.literal("transform"),
			v.literal("review"),
			v.literal("lab"),
		),
	},
	handler: async (ctx, args) => {
		const userId = await requireUserId(ctx);
		const document = await requireOwnedDocument(ctx, args.documentId);
		const active = await activeRunRow(ctx, {
			userId,
			...args,
			sourceNodeId: document.currentNodeId,
		});
		const activeRun = active ? await ctx.db.get(active.runId) : null;
		if (
			activeRun &&
			activeRun.sourceNodeId === document.currentNodeId &&
			isRecoverableRun(activeRun) &&
			(activeRun.status !== "succeeded" ||
				(await runApplicableNow(ctx, activeRun)))
		) {
			return activeRun;
		}
		for await (const run of recentRuns(ctx, {
			userId,
			...args,
			sourceNodeId: document.currentNodeId,
		})) {
			if (
				isRecoverableRun(run) &&
				(run.status !== "succeeded" || (await runApplicableNow(ctx, run)))
			) {
				return run;
			}
		}
		return null;
	},
});

export const acknowledge = mutation({
	args: { requestId: v.string() },
	handler: async (ctx, args) => {
		const userId = await requireUserId(ctx);
		const run = await ctx.db
			.query("aiRuns")
			.withIndex("by_user_request", (q) =>
				q.eq("userId", userId).eq("requestId", args.requestId),
			)
			.unique();
		if (!run) return { acknowledged: false as const };
		if (mayStillSettle(run)) return { acknowledged: false as const };
		await markReleased(ctx, run);
		await clearActiveRun(ctx, run);
		if (run.kind === "transform" && run.status === "failed") {
			return {
				acknowledged: run.acknowledgedAt !== undefined,
				status: run.status,
				errorCode: run.errorCode,
			};
		}
		return { acknowledged: true as const, status: run.status };
	},
});

export const cancel = mutation({
	args: { requestId: v.string() },
	handler: async (ctx, args) => {
		const userId = await requireUserId(ctx);
		const run = await ctx.db
			.query("aiRuns")
			.withIndex("by_user_request", (q) =>
				q.eq("userId", userId).eq("requestId", args.requestId),
			)
			.unique();
		if (!run)
			return { cancelled: false as const, reason: "not_found" as const };
		if (run.status === "provider_started" || run.status === "outcome_unknown") {
			if (mayStillSettle(run)) {
				return {
					cancelled: false as const,
					reason: "outcome_unknown" as const,
				};
			}
			await markReleased(ctx, run);
			await clearActiveRun(ctx, run);
			return { cancelled: true as const };
		}
		if (run.status !== "reserved") {
			return { cancelled: false as const, reason: "terminal" as const };
		}
		const now = Date.now();
		await ctx.db.patch(run._id, {
			status: "cancelled",
			completedAt: now,
			updatedAt: now,
		});
		await clearActiveRun(ctx, run);
		return { cancelled: true as const };
	},
});

export const usageSummary = query({
	args: { since: v.number() },
	handler: async (ctx, args) => {
		const userId = await requireUserId(ctx);
		if (!Number.isFinite(args.since) || args.since < 0) {
			aiError("invalid_argument", "Invalid usage range.");
		}
		const rows = await ctx.db
			.query("aiUsage")
			.withIndex("by_user_created", (q) =>
				q.eq("userId", userId).gte("createdAt", args.since),
			)
			.take(2_000);
		const byKind = {
			transform: { requests: 0, costMicros: 0 },
			review: { requests: 0, costMicros: 0 },
			lab: { requests: 0, costMicros: 0 },
			embed: { requests: 0, costMicros: 0 },
		};
		let costMicros = 0;
		const requestIds = new Set<string>();
		const requestIdsByKind = {
			transform: new Set<string>(),
			review: new Set<string>(),
			lab: new Set<string>(),
			embed: new Set<string>(),
		};
		for (const row of rows) {
			requestIds.add(row.runId);
			requestIdsByKind[row.kind].add(row.runId);
			byKind[row.kind].costMicros += row.costMicros;
			costMicros += row.costMicros;
		}
		for (const kind of ["transform", "review", "lab", "embed"] as const) {
			byKind[kind].requests = requestIdsByKind[kind].size;
		}
		return {
			requests: requestIds.size,
			costMicros,
			byKind,
			truncated: rows.length === 2_000,
		};
	},
});

export const startDocumentCleanup = internalMutation({
	args: { documentId: v.id("documents"), userId: v.string() },
	handler: async (ctx, args) => await enqueueDocumentCleanup(ctx, args),
});

export const cleanupDeletedDocument = internalMutation({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) =>
		await cleanupDocumentBatch(ctx, args.documentId),
});
