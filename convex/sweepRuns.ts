import type { GenericMutationCtx } from "convex/server";
import { v } from "convex/values";
import { z } from "zod";
import type { DataModel } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";

type MutationCtx = GenericMutationCtx<DataModel>;

const ACTIVE_FOR_MS = 60 * 60 * 1000;
const RESUMABLE_FOR_MS = 48 * 60 * 60 * 1000;
const HISTORY_PAGE_ROWS = 512;
const HISTORY_PAGE_BYTES = 4 * 1024 * 1024;

export type SweepName = "retentionSweep" | "orphanSweep";

const stateSchema = z.object({
	run: z.string(),
	startedAt: z.number(),
	cursor: z.string().nullable(),
	documentsDone: z.boolean(),
	cutoff: z.number(),
	complete: z.boolean(),
});

type SweepState = z.infer<typeof stateSchema>;

const parseState = (cursor: string | number): SweepState =>
	stateSchema.parse(JSON.parse(String(cursor)));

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
	const open = existing && !existing.done ? parseState(existing.cursor) : null;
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
	const state = parseState(existing.cursor);
	return state.run === run ? state : null;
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
