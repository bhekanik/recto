import type { GenericMutationCtx } from "convex/server";
import { getDocumentSize, v } from "convex/values";
import { z } from "zod";
import type { DataModel, Id } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";

type MutationCtx = GenericMutationCtx<DataModel>;

const ACTIVE_FOR_MS = 60 * 60 * 1000;
const RESUMABLE_FOR_MS = 48 * 60 * 60 * 1000;
const HISTORY_PAGE_ROWS = 512;
const HISTORY_PAGE_BYTES = 2 * 1024 * 1024;
const ANCESTRY_NODES = 256;
const READ_RESERVE = 2 * 1024 * 1024;

export type SweepName = "retentionSweep" | "orphanSweep";

const stateSchema = z.object({
	run: z.string(),
	startedAt: z.number(),
	cursor: z.string().nullable(),
	documentsDone: z.boolean(),
	cutoff: z.number(),
	complete: z.boolean(),
	attempts: z.number(),
	skipped: z.number().default(0),
	keepUntil: z.number().default(0),
});

type SweepState = z.infer<typeof stateSchema>;

function parseState(
	name: SweepName,
	cursor: string | number,
): SweepState | null {
	try {
		return stateSchema.parse(JSON.parse(String(cursor)));
	} catch (error) {
		console.error(`${name}: unreadable state`, error);
		return null;
	}
}

async function row(ctx: MutationCtx, name: SweepName) {
	return await ctx.db
		.query("migrationProgress")
		.withIndex("by_name", (q) => q.eq("name", name))
		.unique();
}

export async function claimSweep(
	ctx: MutationCtx,
	name: SweepName,
	cutoff: number,
): Promise<string | null> {
	const existing = await row(ctx, name);
	const now = Date.now();
	const open =
		existing && !existing.done ? parseState(name, existing.cursor) : null;
	if (open && existing && now - existing.updatedAt < ACTIVE_FOR_MS) return null;
	const resumed =
		open && now - open.startedAt < RESUMABLE_FOR_MS ? open : undefined;
	const run = crypto.randomUUID();
	await saveSweep(ctx, name, {
		...(resumed ?? {
			startedAt: now,
			cursor: null,
			documentsDone: false,
			cutoff,
			complete: true,
			attempts: 0,
			skipped: 0,
			keepUntil: 0,
		}),
		run,
	});
	return run;
}

export async function readSweep(
	ctx: MutationCtx,
	name: SweepName,
	run: string,
): Promise<SweepState | null> {
	const existing = await row(ctx, name);
	if (!existing || existing.done) return null;
	const state = parseState(name, existing.cursor);
	return state?.run === run ? state : null;
}

export async function isSweepOpen(
	ctx: MutationCtx,
	name: SweepName,
): Promise<boolean> {
	return (await row(ctx, name))?.done === false;
}

export async function markSweepIncomplete(
	ctx: MutationCtx,
	name: SweepName,
	documentId: Id<"documents">,
): Promise<void> {
	const existing = await row(ctx, name);
	if (!existing || existing.done) return;
	const state = parseState(name, existing.cursor);
	if (!state?.complete) return;
	console.error(`${name}: node not indexed as it was written`, documentId);
	await ctx.db.patch(existing._id, {
		cursor: JSON.stringify({ ...state, complete: false }),
	});
}

export async function saveSweep(
	ctx: MutationCtx,
	name: SweepName,
	state: SweepState,
	done = false,
): Promise<void> {
	const existing = await row(ctx, name);
	const fields = {
		cursor: JSON.stringify(state),
		done,
		updatedAt: Date.now(),
	};
	if (existing) await ctx.db.patch(existing._id, fields);
	else await ctx.db.insert("migrationProgress", { name, ...fields });
}

export const historyPage = internalQuery({
	args: {
		documentId: v.id("documents"),
		cursor: v.union(v.string(), v.null()),
	},
	handler: async (ctx, args) =>
		await ctx.db
			.query("docNodes")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.paginate({
				cursor: args.cursor,
				numItems: HISTORY_PAGE_ROWS,
				maximumBytesRead: HISTORY_PAGE_BYTES,
			}),
});

export const ancestry = internalQuery({
	args: { documentId: v.id("documents"), nodeId: v.string() },
	handler: async (ctx, args) => {
		const nodeIds: string[] = [];
		let next: string | null = args.nodeId;
		while (next !== null && nodeIds.length < ANCESTRY_NODES) {
			const { bytesRead } = await ctx.meta.getTransactionMetrics();
			if (bytesRead.remaining < READ_RESERVE) break;
			const nodeId: string = next;
			const node = await ctx.db
				.query("docNodes")
				.withIndex("by_document_node", (q) =>
					q.eq("documentId", args.documentId).eq("nodeId", nodeId),
				)
				.unique();
			if (!node) throw new Error(`Unknown node: ${nodeId}`);
			nodeIds.push(nodeId);
			next = node.snapshot === undefined ? node.parentNodeId : null;
		}
		return { nodeIds, next };
	},
});

export const historyNodes = internalQuery({
	args: { documentId: v.id("documents"), nodeIds: v.array(v.string()) },
	handler: async (ctx, args) => {
		const nodes: { patch: string; snapshot?: string }[] = [];
		let bytes = 0;
		for (const nodeId of args.nodeIds) {
			if (bytes > HISTORY_PAGE_BYTES) break;
			const node = await ctx.db
				.query("docNodes")
				.withIndex("by_document_node", (q) =>
					q.eq("documentId", args.documentId).eq("nodeId", nodeId),
				)
				.unique();
			if (!node) throw new Error(`Unknown node: ${nodeId}`);
			bytes += getDocumentSize(node);
			nodes.push({ patch: node.patch, snapshot: node.snapshot });
		}
		return nodes;
	},
});
