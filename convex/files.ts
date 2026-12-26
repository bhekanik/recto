import type { GenericMutationCtx } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { DataModel, Id } from "./_generated/dataModel";
import {
	internalAction,
	internalMutation,
	internalQuery,
	mutation,
	query,
} from "./_generated/server";
import { assertNotDeleting } from "./accountGuard";
import { syncBlobReferences, syncBlobTokens } from "./blobReferences";
import { requireUserId } from "./documents";
import { markHistory } from "./markHistory";
import { storageFileTokens } from "./storageTokens";
import { claimSweep, isSweepOpen, readSweep, saveSweep } from "./sweepRuns";

/**
 * Image (and other blob) storage lives in Convex's built-in `_storage` system
 * table — NOT inline in the Markdown string, whose ~1 MiB ceiling governs the
 * document text only (overview §8). The client uploads bytes through the HTTP
 * action and inserts its canonical `![alt](url)` reference.
 */

/**
 * Compatibility URL for tabs loaded before `/upload-image` shipped.
 *
 * Old code still asks this mutation for a URL and POSTs bytes to it. Returning
 * another signed storage URL would preserve the account-deletion race, so this
 * returns a one-hour capability URL handled by our own HTTP action. That action
 * stores and claims the file before replying with the same `{storageId}` shape
 * the old client expects.
 */
export const LEGACY_UPLOAD_GRANT_MS = 60 * 60 * 1000;
export const LEGACY_SIGNED_UPLOAD_CUTOVER_MS = 60 * 60 * 1000;
const LEGACY_SIGNED_UPLOAD_CUTOVER = "signed-storage-upload-v1";

export const generateUploadUrl = mutation({
	args: {},
	handler: async (ctx) => {
		const userId = await requireUserId(ctx);
		const siteUrl = process.env.CONVEX_SITE_URL;
		if (!siteUrl) throw new Error("CONVEX_SITE_URL is unavailable");
		const token = crypto.randomUUID();
		await ctx.db.insert("legacyUploadGrants", {
			token,
			userId,
			expiresAt: Date.now() + LEGACY_UPLOAD_GRANT_MS,
		});
		return new URL(
			`/upload-image-legacy?token=${encodeURIComponent(token)}`,
			siteUrl,
		).toString();
	},
});

/**
 * Ceiling on one uploaded file. Convex storage itself allows far more; this is
 * about what a writing app should accept inline, and it keeps a single request
 * bounded.
 */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export const UPLOAD_TOO_LARGE_MESSAGE =
	"That image is too large to upload (20 MiB limit).";

/**
 * Claim a blob the HTTP upload action has just stored, and return its URL.
 * Internal because the storage id comes from the action that created it, and
 * the user id from the JWT that action already verified.
 */
export const claimUpload = internalMutation({
	args: { storageId: v.id("_storage"), userId: v.string() },
	handler: async (ctx, args) => {
		// Same fence as every user-facing mutation: an upload started before a
		// deletion must not land a file the purge has already been past.
		await assertNotDeleting(ctx, args.userId);
		const existing = await ctx.db
			.query("blobs")
			.withIndex("by_storage", (q) => q.eq("storageId", args.storageId))
			.unique();
		if (!existing) {
			await ctx.db.insert("blobs", {
				storageId: args.storageId,
				ownerUserId: args.userId,
				kind: "upload",
				createdAt: Date.now(),
			});
		}
		return await ctx.storage.getUrl(args.storageId);
	},
});

/** Consume the capability returned to a pre-deploy browser tab. */
export const consumeLegacyUpload = internalMutation({
	args: { token: v.string(), storageId: v.id("_storage") },
	handler: async (ctx, args) => {
		const grant = await ctx.db
			.query("legacyUploadGrants")
			.withIndex("by_token", (q) => q.eq("token", args.token))
			.unique();
		if (!grant || grant.expiresAt <= Date.now()) {
			if (grant) await ctx.db.delete(grant._id);
			return { accepted: false as const, url: null };
		}
		await assertNotDeleting(ctx, grant.userId);
		const url = await ctx.storage.getUrl(args.storageId);
		if (url === null) {
			await ctx.db.delete(grant._id);
			return { accepted: false as const, url: null };
		}
		const existing = await ctx.db
			.query("blobs")
			.withIndex("by_storage", (q) => q.eq("storageId", args.storageId))
			.unique();
		if (!existing) {
			await ctx.db.insert("blobs", {
				storageId: args.storageId,
				ownerUserId: grant.userId,
				kind: "upload",
				createdAt: Date.now(),
			});
		}
		await ctx.db.delete(grant._id);
		return {
			accepted: true as const,
			url,
		};
	},
});

export const sweepLegacyUploadGrants = internalMutation({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const expired = await ctx.db
			.query("legacyUploadGrants")
			.withIndex("by_expires", (q) => q.lte("expiresAt", Date.now()))
			.take(Math.max(1, Math.min(args.limit ?? 256, 256)));
		for (const grant of expired) await ctx.db.delete(grant._id);
		return { deleted: expired.length };
	},
});

/**
 * Start the deploy cutover for signed URLs issued by the previous backend.
 * Repeated cron/manual calls preserve the first timestamp; moving it forward
 * would keep deletion disabled forever.
 */
export const startLegacyUploadCutover = internalMutation({
	args: {},
	handler: async (ctx) => {
		const existing = await ctx.db
			.query("legacyUploadCutovers")
			.withIndex("by_name", (q) => q.eq("name", LEGACY_SIGNED_UPLOAD_CUTOVER))
			.unique();
		if (existing) return { safeAfter: existing.safeAfter, started: false };
		const safeAfter = Date.now() + LEGACY_SIGNED_UPLOAD_CUTOVER_MS;
		await ctx.db.insert("legacyUploadCutovers", {
			name: LEGACY_SIGNED_UPLOAD_CUTOVER,
			safeAfter,
		});
		return { safeAfter, started: true };
	},
});

export const getLegacyUploadCutover = internalQuery({
	args: {},
	handler: async (ctx) => {
		const row = await ctx.db
			.query("legacyUploadCutovers")
			.withIndex("by_name", (q) => q.eq("name", LEGACY_SIGNED_UPLOAD_CUTOVER))
			.unique();
		return row ? { safeAfter: row.safeAfter } : null;
	},
});

/**
 * Record who owns a freshly uploaded blob, and hand back its servable URL.
 *
 * The signed-upload-URL pattern means the bytes never pass through a mutation,
 * so this is the first moment the server learns the storage id exists. Without
 * it a blob has no owner at all: account deletion would have to guess from
 * "whose markdown mentions this URL", which deletes someone else's file as soon
 * as a URL is shared and misses files referenced only from history (ADR-21).
 *
 * Replaces the `getImageUrl` round trip the upload path used to make — same one
 * call, now with ownership recorded. Idempotent on `storageId`.
 */
export const registerUpload = mutation({
	args: { storageId: v.id("_storage") },
	handler: async (ctx, args) => {
		const userId = await requireUserId(ctx);

		const existing = await ctx.db
			.query("blobs")
			.withIndex("by_storage", (q) => q.eq("storageId", args.storageId))
			.unique();
		if (!existing) {
			await ctx.db.insert("blobs", {
				storageId: args.storageId,
				ownerUserId: userId,
				kind: "upload",
				createdAt: Date.now(),
			});
		}

		return await ctx.storage.getUrl(args.storageId);
	},
});

/**
 * Record ownership of a generated export blob. Called by the `export.docx`
 * action, which cannot write to the database itself; `userId` comes from the
 * JWT the action already verified, never from a caller argument.
 */
export const registerExport = internalMutation({
	args: { storageId: v.id("_storage"), userId: v.string() },
	handler: async (ctx, args) => {
		// The action authenticated before rendering, which can take long enough
		// for a deletion to run to completion underneath it. Without this the
		// export would register — and hand out a working bearer URL — for an
		// account that no longer exists. Throwing here makes `export.docx`'s
		// catch delete the file it just stored.
		await assertNotDeleting(ctx, args.userId);
		const existing = await ctx.db
			.query("blobs")
			.withIndex("by_storage", (q) => q.eq("storageId", args.storageId))
			.unique();
		if (existing) return;
		await ctx.db.insert("blobs", {
			storageId: args.storageId,
			ownerUserId: args.userId,
			kind: "export",
			createdAt: Date.now(),
		});
	},
});

/** Resolve a stored file id to a servable URL (null if missing). Auth-gated. */
export const getImageUrl = query({
	args: { storageId: v.id("_storage") },
	handler: async (ctx, args) => {
		await requireUserId(ctx);
		return await ctx.storage.getUrl(args.storageId);
	},
});

/**
 * Grace window before an unreferenced blob may be deleted. Prevents racing an
 * upload whose `![alt](url)` markdown insert hasn't synced yet (the client
 * uploads bytes first, then writes the reference). 24h is deliberate — longer
 * than the sync debounce + any plausible offline window; don't shorten it
 * (plan 013 maintenance notes).
 */
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * Orphaned-blob GC sweep (plan 013), run daily by cron.
 *
 * First every document and its history is re-indexed into `blobRefs`, then each
 * stored file older than the grace window with no index row is deleted. The
 * index is what protects a reference written while the sweep is under way,
 * because every write path updates it in the same transaction. A history node
 * is indexed by its rebuilt text around the change as well as by its patch,
 * since a patch trims the shared prefix and suffix and can hold half a URL.
 *
 * A document whose history cannot be indexed is skipped and counted in the run's
 * saved state. History rows are never rewritten and a file's URL does not exist
 * before the file, so such a document can only use files stored before its last
 * history row: those are all kept, whoever owns them, and newer ones are swept.
 * If a document's current text could not be indexed, or a write while the sweep
 * is under way, the run deletes nothing. `graceMs` is overridable for tests only.
 */
export const orphanSweep = internalMutation({
	args: { graceMs: v.optional(v.number()) },
	handler: async (ctx, args) => await startOrphanSweep(ctx, args.graceMs),
});

export const resumeOrphanSweep = internalMutation({
	args: {},
	handler: async (ctx) =>
		(await isSweepOpen(ctx, "orphanSweep"))
			? await startOrphanSweep(ctx)
			: { started: false },
});

async function startOrphanSweep(
	ctx: GenericMutationCtx<DataModel>,
	graceMs = ORPHAN_GRACE_MS,
): Promise<{ started: boolean }> {
	const run = await claimSweep(ctx, "orphanSweep", Date.now() - graceMs);
	if (!run) return { started: false };
	const state = await readSweep(ctx, "orphanSweep", run);
	await ctx.scheduler.runAfter(
		0,
		state?.documentsDone ? internal.files.sweepFiles : internal.files.markNext,
		{ run },
	);
	return { started: true };
}

const MARK_ATTEMPTS = 2;

export const claimMark = internalMutation({
	args: { run: v.string() },
	handler: async (ctx, args) => {
		const state = await readSweep(ctx, "orphanSweep", args.run);
		if (!state) return null;
		const result = await ctx.db
			.query("documents")
			.paginate({ numItems: 1, cursor: state.cursor });
		const document = result.page[0];
		let complete = true;
		if (document) {
			try {
				await syncBlobReferences(
					ctx,
					document.userId,
					"document",
					document._id,
					[document.markdown, document.overflowMarkdown ?? ""],
				);
			} catch (error) {
				console.error("orphanSweep: document not indexed", document._id, error);
				complete = false;
			}
		}
		const skipped = document && state.attempts >= MARK_ATTEMPTS;
		if (skipped) {
			console.error(
				`orphanSweep: history skipped after ${state.attempts} stopped attempts`,
				document._id,
			);
		}
		await saveSweep(ctx, "orphanSweep", {
			...state,
			attempts: state.attempts + 1,
		});
		return {
			documentId: skipped ? null : (document?._id ?? null),
			skippedId: skipped ? document._id : undefined,
			cursor: result.continueCursor,
			last: result.isDone,
			complete,
		};
	},
});

export const markNodes = internalMutation({
	args: {
		documentId: v.id("documents"),
		nodes: v.array(
			v.object({ id: v.id("docNodes"), tokens: v.array(v.string()) }),
		),
	},
	handler: async (ctx, args) => {
		const document = await ctx.db.get(args.documentId);
		if (!document) return;
		for (const node of args.nodes) {
			if (!(await ctx.db.get(node.id))) continue;
			await syncBlobTokens(ctx, document.userId, "node", node.id, node.tokens);
		}
	},
});

export const advanceMark = internalMutation({
	args: {
		run: v.string(),
		cursor: v.string(),
		last: v.boolean(),
		complete: v.boolean(),
		skippedId: v.optional(v.id("documents")),
	},
	handler: async (ctx, args) => {
		const state = await readSweep(ctx, "orphanSweep", args.run);
		if (!state) return;
		const { skippedId } = args;
		const lastNode =
			skippedId &&
			(await ctx.db
				.query("docNodes")
				.withIndex("by_document", (q) => q.eq("documentId", skippedId))
				.order("desc")
				.first());
		await saveSweep(ctx, "orphanSweep", {
			...state,
			cursor: args.last ? null : args.cursor,
			documentsDone: args.last,
			attempts: 0,
			complete: state.complete && args.complete,
			skipped: state.skipped + (skippedId || !args.complete ? 1 : 0),
			keepUntil: Math.max(state.keepUntil, lastNode?._creationTime ?? 0),
		});
		await ctx.scheduler.runAfter(
			0,
			args.last ? internal.files.sweepFiles : internal.files.markNext,
			{ run: args.run },
		);
	},
});

export const markNext = internalAction({
	args: { run: v.string() },
	handler: async (ctx, args): Promise<void> => {
		const claim: {
			documentId: Id<"documents"> | null;
			skippedId?: Id<"documents">;
			cursor: string;
			last: boolean;
			complete: boolean;
		} | null = await ctx.runMutation(internal.files.claimMark, args);
		if (!claim) return;
		let skippedId = claim.skippedId;
		if (claim.documentId) {
			try {
				await markHistory(ctx, claim.documentId);
			} catch (error) {
				console.error(
					"orphanSweep: history not indexed",
					claim.documentId,
					error,
				);
				skippedId = claim.documentId;
			}
		}
		await ctx.runMutation(internal.files.advanceMark, {
			run: args.run,
			cursor: claim.cursor,
			last: claim.last,
			complete: claim.complete,
			skippedId,
		});
	},
});

const FILE_PAGE = 64;

export const sweepFiles = internalMutation({
	args: { run: v.string() },
	handler: async (ctx, args) => {
		const state = await readSweep(ctx, "orphanSweep", args.run);
		if (!state) return;
		if (!state.complete) {
			console.error("orphanSweep: references incomplete, nothing deleted");
			await saveSweep(ctx, "orphanSweep", state, true);
			return;
		}
		if (state.keepUntil >= state.cutoff) {
			console.error(
				"orphanSweep: a skipped history could use every file, nothing deleted",
			);
			await saveSweep(ctx, "orphanSweep", state, true);
			return;
		}
		const result = await ctx.db.system
			.query("_storage")
			.withIndex("by_creation_time", (q) =>
				q
					.gt("_creationTime", state.keepUntil)
					.lt("_creationTime", state.cutoff),
			)
			.paginate({ numItems: FILE_PAGE, cursor: state.cursor });
		for (const file of result.page) {
			const url = await ctx.storage.getUrl(file._id);
			if (url === null) continue;
			let referenced = false;
			for (const token of storageFileTokens(file._id, url)) {
				const reference = await ctx.db
					.query("blobRefs")
					.withIndex("by_token", (q) => q.eq("token", token))
					.first();
				if (reference) {
					referenced = true;
					break;
				}
			}
			if (referenced) continue;
			await deleteBlobRow(ctx, file._id);
			await ctx.storage.delete(file._id);
		}
		await saveSweep(
			ctx,
			"orphanSweep",
			{ ...state, cursor: result.continueCursor },
			result.isDone,
		);
		if (!result.isDone) {
			await ctx.scheduler.runAfter(0, internal.files.sweepFiles, args);
		}
	},
});

/**
 * Delete one stored blob. Used by the scheduler to expire a generated `.docx`
 * (convex/export.ts).
 *
 * `ctx.storage.delete` throws "Delete on non-existent doc" for a file that is
 * already gone, and an expiry can genuinely fire after the account purge or an
 * earlier sweep removed the same blob. That is the outcome this wanted, not a
 * failure worth retrying, so the row is checked first.
 */
export const deleteStoredFile = internalMutation({
	args: { storageId: v.id("_storage") },
	handler: async (ctx, args) => {
		await deleteBlobRow(ctx, args.storageId);
		const existing = await ctx.db.system.get(args.storageId);
		if (existing === null) return;
		await ctx.storage.delete(args.storageId);
	},
});

/**
 * Drop the ownership row for a blob that is going away. Every path that deletes
 * a stored file goes through this, or `blobs` accumulates rows pointing at
 * storage ids that no longer exist and the account purge keeps "finding" work.
 */
export async function deleteBlobRow(
	ctx: GenericMutationCtx<DataModel>,
	storageId: Id<"_storage">,
): Promise<void> {
	const row = await ctx.db
		.query("blobs")
		.withIndex("by_storage", (q) => q.eq("storageId", storageId))
		.unique();
	if (row) await ctx.db.delete(row._id);
}
