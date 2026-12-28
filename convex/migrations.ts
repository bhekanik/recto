import type { GenericMutationCtx } from "convex/server";
import { getDocumentSize, v } from "convex/values";
import { z } from "zod";
import { internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { claimBlob } from "./accountPurge";
import { syncBlobReferences, syncBlobTokens } from "./blobReferences";
import {
	removeDocumentSummary,
	SUMMARY_BACKFILL,
	syncDocumentSummary,
} from "./documentSummaries";
import { storageFileTokens } from "./storageTokens";
import { markSweepIncomplete } from "./sweepRuns";

type MutationCtx = GenericMutationCtx<DataModel>;

/**
 * One-shot backfills for the fields ADR-21 added that existing rows cannot
 * derive on their own. Each is an internal mutation run after deploy
 * (`bunx convex run --prod migrations:… '{}'`), each is idempotent, and each is
 * bounded so it can be run repeatedly until it reports `done`.
 *
 * Progress lives in `migrationProgress` rather than in the caller's hands: a
 * cursor the operator has to copy back in is a cursor that gets lost halfway
 * through, and these are exactly the jobs nobody runs twice on purpose.
 *
 * None of them is on any request path. Without them, account deletion is
 * correct for everything created after this deploy and conservatively
 * incomplete for what came before — which is the right way round.
 */

// Author rows carry the full patch/snapshot, so four legacy rows stay far
// below the 16 MiB transaction read ceiling.
const BACKFILL_BATCH = 4;
const REFERENCE_SCAN_BYTES = 4 * 1024 * 1024;
// A source can carry 512 tokens. Four rows keep the aggregate writes below
// Convex's 16,000-document transaction ceiling even in the worst case.
const REFERENCE_SCAN_ROWS = 4;
const TITLE_MODE_BATCH = 64;
const SUMMARY_BATCH = 64;
const SUMMARY_SCAN_BYTES = 4 * 1024 * 1024;
const SUMMARY_STALLED_MS = 10 * 60 * 1000;
const WALK_BYTES_RESERVE = 1024 * 1024;
const WALK_QUERY_RESERVE = 16;

/** `review:<userId>` is the origin `review.reviewerAppend` has always written. */
const REVIEW_ORIGIN_PREFIX = "review:";

async function readCursor(ctx: MutationCtx, name: string): Promise<number> {
	const row = await ctx.db
		.query("migrationProgress")
		.withIndex("by_name", (q) => q.eq("name", name))
		.unique();
	return typeof row?.cursor === "number" ? row.cursor : 0;
}

async function readPageCursor(
	ctx: MutationCtx,
	name: string,
): Promise<string | null> {
	const row = await ctx.db
		.query("migrationProgress")
		.withIndex("by_name", (q) => q.eq("name", name))
		.unique();
	return typeof row?.cursor === "string" ? row.cursor : null;
}

async function writeCursor(
	ctx: MutationCtx,
	name: string,
	cursor: number | string,
	done: boolean,
): Promise<void> {
	const row = await ctx.db
		.query("migrationProgress")
		.withIndex("by_name", (q) => q.eq("name", name))
		.unique();
	const now = Date.now();
	if (row) await ctx.db.patch(row._id, { cursor, done, updatedAt: now });
	else
		await ctx.db.insert("migrationProgress", {
			name,
			cursor,
			done,
			updatedAt: now,
		});
}

function clampLimit(limit: number | undefined, max: number): number {
	return Math.max(1, Math.min(limit ?? max, max));
}

/**
 * Preserve every title created before title provenance was stored. Guessing
 * that an old title was derived could overwrite a name the writer chose.
 */
export const backfillDocumentTitleModes = internalMutation({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const name = "backfillDocumentTitleModes";
		const limit = clampLimit(args.limit, TITLE_MODE_BATCH);
		const cursor = await readPageCursor(ctx, name);
		const result = await ctx.db.query("documents").paginate({
			numItems: limit,
			cursor,
			maximumRowsRead: limit,
			maximumBytesRead: 4 * 1024 * 1024,
		});

		let updated = 0;
		for (const document of result.page) {
			if (document.titleMode !== undefined) continue;
			await ctx.db.patch(document._id, { titleMode: "manual" });
			updated += 1;
		}

		await writeCursor(ctx, name, result.continueCursor, result.isDone);
		return { scanned: result.page.length, updated, done: result.isDone };
	},
});

/**
 * Copy the reviewer id out of `docNodes.origin` into the indexed
 * `authorUserId`, for suggestion nodes written before that field existed.
 * Nodes whose origin is not a `review:` tag are skipped — owner-authored nodes
 * have no separate author.
 */
export const backfillNodeAuthors = internalMutation({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const name = "backfillNodeAuthors";
		const limit = clampLimit(args.limit, BACKFILL_BATCH);
		const cursor = await readCursor(ctx, name);

		const nodes = await ctx.db
			.query("docNodes")
			.withIndex("by_creation_time", (q) => q.gt("_creationTime", cursor))
			.take(limit);

		let updated = 0;
		for (const node of nodes) {
			if (node.authorUserId !== undefined) continue;
			if (!node.origin.startsWith(REVIEW_ORIGIN_PREFIX)) continue;
			const reviewer = node.origin.slice(REVIEW_ORIGIN_PREFIX.length);
			if (!reviewer || reviewer === "deleted-user") continue;
			await ctx.db.patch(node._id, { authorUserId: reviewer });
			updated += 1;
		}

		const done = nodes.length < limit;
		await writeCursor(ctx, name, nodes.at(-1)?._creationTime ?? cursor, done);
		return { scanned: nodes.length, updated, done };
	},
});

/**
 * Attach `branchId` to suggestion nodes by walking each review branch from its
 * head back to its base — the only record of which nodes belong to a branch,
 * since branch membership was never stored.
 *
 * Account deletion no longer depends on this metadata: partial acceptance
 * makes branch status too coarse. The backfill remains for older runbooks and
 * any future branch-history tooling.
 */
export const backfillNodeBranches = internalMutation({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const name = "backfillNodeBranches";
		// One branch per pass. Each node read includes its patch/snapshot, so the
		// walk also stops from live transaction metrics before exhausting limits.
		const limit = clampLimit(args.limit, 1);
		const cursor = await readCursor(ctx, name);

		const branches = await ctx.db
			.query("reviewBranches")
			.withIndex("by_creation_time", (q) => q.gt("_creationTime", cursor))
			.take(limit);

		let updated = 0;
		for (const branch of branches) {
			let nodeId: string | null = branch.headNodeId;
			for (let step = 0; step < 512 && nodeId !== null; step += 1) {
				if (nodeId === branch.baseNodeId) break;
				const metrics = await ctx.meta.getTransactionMetrics();
				if (
					metrics.bytesRead.remaining < WALK_BYTES_RESERVE ||
					metrics.databaseQueries.remaining < WALK_QUERY_RESERVE
				) {
					break;
				}
				const node = await ctx.db
					.query("docNodes")
					.withIndex("by_document_node", (q) =>
						q
							.eq("documentId", branch.documentId)
							.eq("nodeId", nodeId as string),
					)
					.unique();
				if (!node) break;
				if (node.branchId === undefined && node.authorUserId !== undefined) {
					await ctx.db.patch(node._id, { branchId: branch._id });
					updated += 1;
				}
				nodeId = node.parentNodeId;
			}
		}

		const done = branches.length < limit;
		await writeCursor(
			ctx,
			name,
			branches.at(-1)?._creationTime ?? cursor,
			done,
		);
		return { scanned: branches.length, updated, done };
	},
});

// ---------------------------------------------------------------------------
// Blob ownership: reference rows first, then claims
// ---------------------------------------------------------------------------

/**
 * Step 1 of the blob-owner backfill: record which user's text mentions which
 * storage token, one bounded batch of documents at a time.
 *
 * The first version of this read EVERY document and EVERY history node on each
 * 64-file batch, which is the shape that blows the per-transaction read limits
 * on any real corpus — and it did that work again for every batch. Building
 * `blobRefs` once, incrementally, makes step 2 a bounded index lookup per file.
 */
export const scanDocumentRefs = internalMutation({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const name = "scanDocumentRefs";
		const limit = clampLimit(args.limit, REFERENCE_SCAN_ROWS);
		const cursor = await readPageCursor(ctx, name);

		const result = await ctx.db.query("documents").paginate({
			numItems: limit,
			cursor,
			maximumRowsRead: limit,
			maximumBytesRead: REFERENCE_SCAN_BYTES,
		});

		for (const doc of result.page) {
			await syncBlobReferences(ctx, doc.userId, "document", doc._id, [
				doc.markdown,
				doc.overflowMarkdown ?? "",
			]);
		}

		await writeCursor(ctx, name, result.continueCursor, result.isDone);
		return { scanned: result.page.length, done: result.isDone };
	},
});

/** Step 1b: the same, over history. An image can be referenced only from a node. */
export const scanNodeRefs = internalMutation({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const name = "scanNodeRefs";
		const limit = clampLimit(args.limit, REFERENCE_SCAN_ROWS);
		const cursor = await readPageCursor(ctx, name);

		const result = await ctx.db.query("docNodes").paginate({
			numItems: limit,
			cursor,
			maximumRowsRead: limit,
			maximumBytesRead: REFERENCE_SCAN_BYTES,
		});

		const ownerCache = new Map<string, string | null>();
		for (const node of result.page) {
			let owner = ownerCache.get(node.documentId);
			if (owner === undefined) {
				owner = (await ctx.db.get(node.documentId))?.userId ?? null;
				ownerCache.set(node.documentId, owner);
			}
			if (owner === null) continue;
			await syncBlobReferences(ctx, owner, "node", node._id, [
				node.patch,
				node.snapshot ?? "",
				node.writing ?? "",
			]);
			if (node.snapshot === undefined) {
				await markSweepIncomplete(ctx, "orphanSweep", node.documentId);
			}
		}

		await writeCursor(ctx, name, result.continueCursor, result.isDone);
		return { scanned: result.page.length, done: result.isDone };
	},
});

/**
 * Step 2: attribute stored files using the reference rows.
 *
 * Conservative by construction — a token more than one user mentions is left
 * unattributed, so no account deletion can take a file another account is still
 * using. An unattributed file is not lost: it stays reachable, and the daily
 * orphan sweep collects it once nothing references it.
 *
 * Reads are bounded by `limit` files, each costing one `getUrl` and at most two
 * index lookups.
 */
export const backfillBlobOwners = internalMutation({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const name = "backfillBlobOwners";
		const limit = clampLimit(args.limit, 64);
		const cursor = await readCursor(ctx, name);

		const files = await ctx.db.system
			.query("_storage")
			.withIndex("by_creation_time", (q) => q.gt("_creationTime", cursor))
			.take(limit);

		let claimed = 0;
		let shared = 0;
		for (const file of files) {
			const already = await ctx.db
				.query("blobs")
				.withIndex("by_storage", (q) => q.eq("storageId", file._id))
				.unique();
			if (already) continue;

			// The served URL's token is what a client actually inserts; the raw id
			// is checked too, as `files.orphanSweep` does. Extracted with the same
			// function the document side uses, so the two cannot disagree.
			const tokens = storageFileTokens(
				file._id,
				await ctx.storage.getUrl(file._id),
			);

			const owners = new Set<string>();
			for (const token of tokens) {
				const refs = await ctx.db
					.query("blobRefs")
					.withIndex("by_token", (q) => q.eq("token", token))
					// Three is enough to know it is more than one.
					.take(3);
				for (const ref of refs) owners.add(ref.ownerUserId);
			}

			if (owners.size !== 1) {
				if (owners.size > 1) shared += 1;
				continue;
			}
			const [owner] = owners;
			if (owner && (await claimBlob(ctx, file._id, owner, "upload"))) {
				claimed += 1;
			}
		}

		const done = files.length < limit;
		await writeCursor(ctx, name, files.at(-1)?._creationTime ?? cursor, done);
		return { scanned: files.length, claimed, shared, done };
	},
});

/** Kept for older deploy runbooks. The reference index is permanent now. */
export const cleanupBlobRefs = internalMutation({
	args: {},
	handler: async () => ({ deleted: 0, done: true }),
});

const summaryPassSchema = z.object({
	run: z.string(),
	phase: z.enum(["copy", "clean"]),
	cursor: z.string().nullable(),
});

type SummaryPass = z.infer<typeof summaryPassSchema>;
type SummaryStep = { scanned: number; cursor: string | null; isDone: boolean };

async function readSummaryPass(ctx: MutationCtx) {
	const row = await ctx.db
		.query("migrationProgress")
		.withIndex("by_name", (q) => q.eq("name", SUMMARY_BACKFILL))
		.unique();
	return (
		row && {
			pass: summaryPassSchema.parse(JSON.parse(String(row.cursor))),
			done: row.done,
			updatedAt: row.updatedAt,
		}
	);
}

async function copySummaries(
	ctx: MutationCtx,
	cursor: string | null,
): Promise<SummaryStep> {
	const result = await ctx.db.query("documents").paginate({
		numItems: SUMMARY_BATCH,
		cursor,
		maximumRowsRead: SUMMARY_BATCH,
		maximumBytesRead: SUMMARY_SCAN_BYTES,
	});
	for (const document of result.page) {
		await syncDocumentSummary(ctx, document);
	}
	return {
		scanned: result.page.length,
		cursor: result.continueCursor,
		isDone: result.isDone,
	};
}

async function removeOrphanSummaries(
	ctx: MutationCtx,
	after: string | null,
): Promise<SummaryStep> {
	const start = after && ctx.db.normalizeId("documents", after);
	const owners = ctx.db
		.query("documentOwners")
		.withIndex("by_document", (q) => (start ? q.gt("documentId", start) : q));
	let scanned = 0;
	let bytes = 0;
	let cursor = after;
	for await (const { documentId } of owners) {
		if (scanned >= SUMMARY_BATCH || bytes >= SUMMARY_SCAN_BYTES) {
			return { scanned, cursor, isDone: false };
		}
		const document = await ctx.db.get(documentId);
		if (document) bytes += getDocumentSize(document);
		else await removeDocumentSummary(ctx, documentId);
		scanned += 1;
		cursor = documentId;
	}
	return { scanned, cursor, isDone: true };
}

export const backfillDocumentSummaries = internalMutation({
	args: { run: v.string() },
	handler: async (ctx, args) => {
		const progress = await readSummaryPass(ctx);
		if (!progress || progress.done || progress.pass.run !== args.run) {
			return { scanned: 0, done: false };
		}
		const { phase, cursor } = progress.pass;
		const step =
			phase === "copy"
				? await copySummaries(ctx, cursor)
				: await removeOrphanSummaries(ctx, cursor);
		const done = phase === "clean" && step.isDone;
		const next: SummaryPass =
			phase === "copy" && step.isDone
				? { run: args.run, phase: "clean", cursor: null }
				: { run: args.run, phase, cursor: step.cursor };
		await writeCursor(ctx, SUMMARY_BACKFILL, JSON.stringify(next), done);
		if (!done) {
			await ctx.scheduler.runAfter(
				0,
				internal.migrations.backfillDocumentSummaries,
				{ run: args.run },
			);
		}
		return { scanned: step.scanned, done };
	},
});

export const resumeDocumentSummaries = internalMutation({
	args: { restart: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		const progress = args.restart ? null : await readSummaryPass(ctx);
		if (progress?.done) return;
		if (progress && Date.now() - progress.updatedAt < SUMMARY_STALLED_MS) {
			return;
		}
		const run = crypto.randomUUID();
		const pass: SummaryPass = progress
			? { ...progress.pass, run }
			: { run, phase: "copy", cursor: null };
		await writeCursor(ctx, SUMMARY_BACKFILL, JSON.stringify(pass), false);
		await ctx.scheduler.runAfter(
			0,
			internal.migrations.backfillDocumentSummaries,
			{ run },
		);
	},
});

const OWNERSHIP_BATCH = 32;
const OWNERSHIP_BLOB_SOURCE_BATCH = 4;

type OwnershipStep = {
	migrated: number;
	deletedDuplicates: number;
	exhausted: boolean;
};

async function migrateWorkspaceBatch(
	ctx: MutationCtx,
	fromUserId: string,
	toUserId: string,
	limit: number,
): Promise<OwnershipStep> {
	const rows = await ctx.db
		.query("workspaces")
		.withIndex("by_user", (q) => q.eq("userId", fromUserId))
		.take(limit);
	let migrated = 0;
	let deletedDuplicates = 0;
	for (const row of rows) {
		const existing =
			row.deviceId !== undefined
				? await ctx.db
						.query("workspaces")
						.withIndex("by_user_device", (q) =>
							q.eq("userId", toUserId).eq("deviceId", row.deviceId),
						)
						.unique()
				: ((
						await ctx.db
							.query("workspaces")
							.withIndex("by_user", (q) => q.eq("userId", toUserId))
							.collect()
					).find((candidate) => candidate.deviceId === undefined) ?? null);
		if (!existing) {
			await ctx.db.patch(row._id, { userId: toUserId });
			migrated += 1;
			continue;
		}
		if (row.updatedAt > existing.updatedAt) {
			await ctx.db.patch(existing._id, {
				updatedAt: row.updatedAt,
				deviceClass: row.deviceClass,
				json: row.json,
				paneTree: row.paneTree,
				openDocumentIds: row.openDocumentIds,
				activePaneId: row.activePaneId,
				perPaneViewState: row.perPaneViewState,
			});
			migrated += 1;
		}
		await ctx.db.delete(row._id);
		deletedDuplicates += 1;
	}
	return { migrated, deletedDuplicates, exhausted: rows.length >= limit };
}

export const migrateUserOwnership = internalMutation({
	args: {
		fromUserId: v.string(),
		toUserId: v.string(),
		toEmail: v.optional(v.string()),
		limit: v.optional(v.number()),
	},
	handler: async (ctx, args) => {
		const fromUserId = args.fromUserId.trim();
		const toUserId = args.toUserId.trim();
		const normalizedToEmail = args.toEmail?.trim().toLowerCase() || undefined;
		if (!fromUserId || !toUserId) {
			throw new Error("Both fromUserId and toUserId are required");
		}
		if (fromUserId === toUserId) {
			throw new Error("fromUserId and toUserId must differ");
		}
		for (const userId of [fromUserId, toUserId]) {
			const deletion = await ctx.db
				.query("accountDeletions")
				.withIndex("by_user", (q) => q.eq("userId", userId))
				.unique();
			if (deletion) {
				throw new Error(
					`Cannot migrate while account deletion is active for ${userId}`,
				);
			}
		}

		let remaining = clampLimit(args.limit, OWNERSHIP_BATCH);
		let migrated = 0;
		let deletedDuplicates = 0;

		const take = <T>(rows: T[]) => {
			remaining = Math.max(0, remaining - rows.length);
			return rows;
		};

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("documents")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { userId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("documentSummaries")
					.withIndex("by_user_updated", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { userId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("documentAccentedIndex")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { userId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("documentOwners")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { userId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const step = await migrateWorkspaceBatch(
				ctx,
				fromUserId,
				toUserId,
				remaining,
			);
			migrated += step.migrated;
			deletedDuplicates += step.deletedDuplicates;
			if (step.exhausted) remaining = 0;
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("settings")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				const existing = await ctx.db
					.query("settings")
					.withIndex("by_user", (q) => q.eq("userId", toUserId))
					.first();
				if (!existing) {
					await ctx.db.patch(row._id, { userId: toUserId });
					migrated += 1;
					continue;
				}
				if (row.updatedAt > existing.updatedAt) {
					await ctx.db.patch(existing._id, {
						json: row.json,
						updatedAt: row.updatedAt,
					});
					migrated += 1;
				}
				await ctx.db.delete(row._id);
				deletedDuplicates += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("aiConsents")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				const existing = await ctx.db
					.query("aiConsents")
					.withIndex("by_user", (q) => q.eq("userId", toUserId))
					.first();
				if (!existing) {
					await ctx.db.patch(row._id, { userId: toUserId });
					migrated += 1;
					continue;
				}
				if (
					row.version > existing.version ||
					(row.version === existing.version &&
						row.acceptedAt > existing.acceptedAt)
				) {
					await ctx.db.patch(existing._id, {
						version: row.version,
						acceptedAt: row.acceptedAt,
					});
					migrated += 1;
				}
				await ctx.db.delete(row._id);
				deletedDuplicates += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("aiCredentials")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				const existing = await ctx.db
					.query("aiCredentials")
					.withIndex("by_user_provider", (q) =>
						q.eq("userId", toUserId).eq("provider", row.provider),
					)
					.unique();
				if (!existing) {
					await ctx.db.patch(row._id, { userId: toUserId });
					migrated += 1;
					continue;
				}
				if (row.updatedAt > existing.updatedAt) {
					await ctx.db.patch(existing._id, {
						ciphertext: row.ciphertext,
						iv: row.iv,
						keyVersion: row.keyVersion,
						last4: row.last4,
						updatedAt: row.updatedAt,
					});
					migrated += 1;
				}
				await ctx.db.delete(row._id);
				deletedDuplicates += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("aiCredentialIntents")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				const existing = await ctx.db
					.query("aiCredentialIntents")
					.withIndex("by_user", (q) => q.eq("userId", toUserId))
					.first();
				if (!existing) {
					await ctx.db.patch(row._id, { userId: toUserId });
					migrated += 1;
					continue;
				}
				await ctx.db.patch(existing._id, {
					generation: Math.max(existing.generation, row.generation),
					updatedAt: Math.max(existing.updatedAt, row.updatedAt),
				});
				await ctx.db.delete(row._id);
				deletedDuplicates += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("aiOAuthSessions")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { userId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("aiRuns")
					.withIndex("by_user_created", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				const existing = await ctx.db
					.query("aiRuns")
					.withIndex("by_user_request", (q) =>
						q.eq("userId", toUserId).eq("requestId", row.requestId),
					)
					.unique();
				if (!existing) {
					await ctx.db.patch(row._id, { userId: toUserId });
					migrated += 1;
					continue;
				}
				await ctx.db.delete(row._id);
				deletedDuplicates += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("aiActiveRuns")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				const existing = await ctx.db
					.query("aiActiveRuns")
					.withIndex("by_user_document_kind_source", (q) =>
						q
							.eq("userId", toUserId)
							.eq("documentId", row.documentId)
							.eq("kind", row.kind)
							.eq("sourceNodeId", row.sourceNodeId),
					)
					.unique();
				if (!existing) {
					await ctx.db.patch(row._id, { userId: toUserId });
					migrated += 1;
					continue;
				}
				if (row.updatedAt > existing.updatedAt) {
					await ctx.db.patch(existing._id, {
						runId: row.runId,
						updatedAt: row.updatedAt,
					});
					migrated += 1;
				}
				await ctx.db.delete(row._id);
				deletedDuplicates += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("aiUsage")
					.withIndex("by_user_created", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { userId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("aiDocumentDeletions")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { userId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("commentReports")
					.withIndex("by_reporter", (q) => q.eq("reporterUserId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				const existing = await ctx.db
					.query("commentReports")
					.withIndex("by_comment_reporter", (q) =>
						q.eq("commentId", row.commentId).eq("reporterUserId", toUserId),
					)
					.unique();
				if (existing) {
					await ctx.db.delete(row._id);
					deletedDuplicates += 1;
					continue;
				}
				await ctx.db.patch(row._id, { reporterUserId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("commentReports")
					.withIndex("by_reported", (q) => q.eq("reportedUserId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { reportedUserId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("userBlocks")
					.withIndex("by_blocker_blocked", (q) =>
						q.eq("blockerUserId", fromUserId),
					)
					.take(remaining),
			);
			for (const row of rows) {
				const existing =
					row.blockedUserId === toUserId
						? true
						: Boolean(
								await ctx.db
									.query("userBlocks")
									.withIndex("by_blocker_blocked", (q) =>
										q
											.eq("blockerUserId", toUserId)
											.eq("blockedUserId", row.blockedUserId),
									)
									.unique(),
							);
				if (existing) {
					await ctx.db.delete(row._id);
					deletedDuplicates += 1;
					continue;
				}
				await ctx.db.patch(row._id, { blockerUserId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("userBlocks")
					.withIndex("by_blocked", (q) => q.eq("blockedUserId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				const existing =
					row.blockerUserId === toUserId
						? true
						: Boolean(
								await ctx.db
									.query("userBlocks")
									.withIndex("by_blocker_blocked", (q) =>
										q
											.eq("blockerUserId", row.blockerUserId)
											.eq("blockedUserId", toUserId),
									)
									.unique(),
							);
				if (existing) {
					await ctx.db.delete(row._id);
					deletedDuplicates += 1;
					continue;
				}
				await ctx.db.patch(row._id, { blockedUserId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("docNodes")
					.withIndex("by_author_document", (q) =>
						q.eq("authorUserId", fromUserId),
					)
					.take(remaining),
			);
			const oldOrigin = `${REVIEW_ORIGIN_PREFIX}${fromUserId}`;
			const nextOrigin = `${REVIEW_ORIGIN_PREFIX}${toUserId}`;
			for (const row of rows) {
				await ctx.db.patch(row._id, {
					authorUserId: toUserId,
					...(row.origin === oldOrigin ? { origin: nextOrigin } : {}),
				});
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("documentShares")
					.withIndex("by_owner_grantee_user", (q) =>
						q.eq("ownerUserId", fromUserId),
					)
					.take(remaining),
			);
			for (const row of rows) {
				const isSelfShare =
					row.granteeUserId === toUserId ||
					(normalizedToEmail !== undefined &&
						row.granteeEmail === normalizedToEmail &&
						(row.granteeUserId === undefined ||
							row.granteeUserId === toUserId));
				if (isSelfShare) {
					await ctx.db.delete(row._id);
					deletedDuplicates += 1;
					continue;
				}
				await ctx.db.patch(row._id, { ownerUserId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("documentShares")
					.withIndex("by_grantee_user", (q) =>
						q.eq("granteeUserId", fromUserId),
					)
					.take(remaining),
			);
			for (const row of rows) {
				if (row.ownerUserId === toUserId) {
					await ctx.db.delete(row._id);
					deletedDuplicates += 1;
					continue;
				}
				await ctx.db.patch(row._id, { granteeUserId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0 && normalizedToEmail !== undefined) {
			const rows = take(
				await ctx.db
					.query("documentShares")
					.withIndex("by_grantee_email", (q) =>
						q.eq("granteeEmail", normalizedToEmail),
					)
					.filter((q) =>
						q.and(
							q.eq(q.field("ownerUserId"), toUserId),
							q.or(
								q.eq(q.field("granteeUserId"), undefined),
								q.eq(q.field("granteeUserId"), toUserId),
							),
						),
					)
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.delete(row._id);
				deletedDuplicates += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("reviewBranches")
					.withIndex("by_reviewer", (q) => q.eq("reviewerUserId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { reviewerUserId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("comments")
					.withIndex("by_author", (q) => q.eq("authorUserId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { authorUserId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("docChunks")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { userId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("writingStats")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				const existing = await ctx.db
					.query("writingStats")
					.withIndex("by_user_date", (q) =>
						q.eq("userId", toUserId).eq("date", row.date),
					)
					.unique();
				if (!existing) {
					await ctx.db.patch(row._id, { userId: toUserId });
					migrated += 1;
					continue;
				}
				await ctx.db.patch(existing._id, {
					words: Math.max(existing.words, row.words),
					updatedAt: Math.max(existing.updatedAt, row.updatedAt),
				});
				await ctx.db.delete(row._id);
				deletedDuplicates += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("blobs")
					.withIndex("by_owner", (q) => q.eq("ownerUserId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { ownerUserId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const rows = take(
				await ctx.db
					.query("legacyUploadGrants")
					.withIndex("by_user", (q) => q.eq("userId", fromUserId))
					.take(remaining),
			);
			for (const row of rows) {
				await ctx.db.patch(row._id, { userId: toUserId });
				migrated += 1;
			}
		}

		if (remaining > 0) {
			const blobLimit = Math.min(remaining, OWNERSHIP_BLOB_SOURCE_BATCH);
			const rows = await ctx.db
				.query("blobRefSources")
				.withIndex("by_owner", (q) => q.eq("ownerUserId", fromUserId))
				.take(blobLimit);
			for (const row of rows) {
				await syncBlobTokens(
					ctx,
					toUserId,
					row.source,
					row.sourceId,
					row.tokens,
				);
				migrated += 1;
			}
			if (rows.length >= blobLimit) remaining = 0;
		}

		return {
			migrated,
			deletedDuplicates,
			done: remaining > 0 && migrated === 0 && deletedDuplicates === 0,
		};
	},
});
