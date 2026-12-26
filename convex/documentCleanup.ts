import type { GenericMutationCtx } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { removeBlobReferences } from "./blobReferences";
import { PurgePass } from "./purgePass";

type MutationCtx = GenericMutationCtx<DataModel>;

const CLEANUP_BATCH = 64;
const STALLED_AFTER_MS = 60 * 60 * 1000;
const RESUME_BATCH = 32;

export async function startDocumentCleanup(
	ctx: MutationCtx,
	args: { documentId: Id<"documents">; userId: string },
): Promise<void> {
	const existing = await ctx.db
		.query("aiDocumentDeletions")
		.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
		.unique();
	const now = Date.now();
	if (existing) await ctx.db.patch(existing._id, { updatedAt: now });
	else {
		await ctx.db.insert("aiDocumentDeletions", {
			...args,
			createdAt: now,
			updatedAt: now,
		});
	}
	await ctx.scheduler.runAfter(0, internal.documentCleanup.run, {
		documentId: args.documentId,
	});
}

export async function drainDocumentRows(
	ctx: MutationCtx,
	pass: PurgePass,
	documentId: Id<"documents">,
): Promise<boolean> {
	const shares = ctx.db
		.query("documentShares")
		.withIndex("by_document", (q) => q.eq("documentId", documentId));
	if (!(await pass.drain(shares))) return false;

	const nodes = ctx.db
		.query("docNodes")
		.withIndex("by_document", (q) => q.eq("documentId", documentId));
	const removeNode = async (node: Doc<"docNodes">) => {
		await removeBlobReferences(ctx, "node", node._id);
		await ctx.db.delete(node._id);
	};
	if (!(await pass.drain(nodes, removeNode))) return false;

	for (const table of [
		"versions",
		"reviewBranches",
		"commentReports",
		"comments",
		"docChunks",
		"aiUsage",
		"aiActiveRuns",
		"aiRuns",
	] as const) {
		const rows = ctx.db
			.query(table)
			.withIndex("by_document", (q) => q.eq("documentId", documentId));
		if (!(await pass.drain(rows))) return false;
	}
	return true;
}

export async function cleanupDocumentBatch(
	ctx: MutationCtx,
	documentId: Id<"documents">,
): Promise<{ done: boolean; deleted: number }> {
	const job = await ctx.db
		.query("aiDocumentDeletions")
		.withIndex("by_document", (q) => q.eq("documentId", documentId))
		.unique();
	if (!job) return { done: true, deleted: 0 };

	const pass = new PurgePass(ctx, CLEANUP_BATCH);
	await drainDocumentRows(ctx, pass, documentId);
	if (pass.deleted === 0) {
		await ctx.db.delete(job._id);
		return { done: true, deleted: 0 };
	}
	await ctx.db.patch(job._id, { updatedAt: Date.now() });
	return { done: false, deleted: pass.deleted };
}

export const run = internalMutation({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) => {
		const result = await cleanupDocumentBatch(ctx, args.documentId);
		if (!result.done) {
			await ctx.scheduler.runAfter(0, internal.documentCleanup.run, args);
		}
		return result;
	},
});

export const resumeStalled = internalMutation({
	args: {},
	handler: async (ctx) => {
		const now = Date.now();
		const stalled = await ctx.db
			.query("aiDocumentDeletions")
			.withIndex("by_updated", (q) => q.lt("updatedAt", now - STALLED_AFTER_MS))
			.take(RESUME_BATCH);
		for (const job of stalled) {
			await ctx.db.patch(job._id, { updatedAt: now });
			await ctx.scheduler.runAfter(0, internal.documentCleanup.run, {
				documentId: job.documentId,
			});
		}
		return { resumed: stalled.length };
	},
});
