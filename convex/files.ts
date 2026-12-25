import type {
	GenericActionCtx,
	GenericMutationCtx,
	PaginationResult,
} from "convex/server";
import { v } from "convex/values";
import { applyPatch, decodePatch } from "../lib/history/patch";
import { internal } from "./_generated/api";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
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
import { extractStorageTokens, storageFileTokens } from "./storageTokens";
import { claimSweep, readSweep, saveSweep } from "./sweepRuns";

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
 * since a patch trims the shared prefix and suffix and can hold half a URL. If
 * anything could not be indexed, the run deletes nothing. `graceMs` is
 * overridable for tests only.
 */
export const orphanSweep = internalMutation({
	args: { graceMs: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const run = await claimSweep(
			ctx,
			"orphanSweep",
			Date.now() - (args.graceMs ?? ORPHAN_GRACE_MS),
		);
		if (!run) return { started: false };
		const state = await readSweep(ctx, "orphanSweep", run);
		await ctx.scheduler.runAfter(
			0,
			state?.documentsDone
				? internal.files.sweepFiles
				: internal.files.markNext,
			{ run },
		);
		return { started: true };
	},
});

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
		await saveSweep(ctx, "orphanSweep", state);
		return {
			documentId: document?._id ?? null,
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
	},
	handler: async (ctx, args) => {
		const state = await readSweep(ctx, "orphanSweep", args.run);
		if (!state) return;
		await saveSweep(ctx, "orphanSweep", {
			...state,
			cursor: args.last ? null : args.cursor,
			documentsDone: args.last,
			complete: state.complete && args.complete,
		});
		await ctx.scheduler.runAfter(
			0,
			args.last ? internal.files.sweepFiles : internal.files.markNext,
			{ run: args.run },
		);
	},
});

/** Characters either side of a change that can complete a URL it touches. */
const URL_REACH = 256;
const MARK_BATCH_NODES = 64;
const MARK_BATCH_TOKENS = 1000;
const MARK_BATCH_BYTES = 4 * 1024 * 1024;

async function eachHistoryNode(
	ctx: GenericActionCtx<DataModel>,
	documentId: Id<"documents">,
	visit: (node: Doc<"docNodes">) => void | Promise<void>,
): Promise<void> {
	let cursor: string | null = null;
	for (;;) {
		const result: PaginationResult<Doc<"docNodes">> = await ctx.runQuery(
			internal.sweepRuns.historyPage,
			{ documentId, cursor },
		);
		for (const node of result.page) await visit(node);
		if (result.isDone) return;
		cursor = result.continueCursor;
	}
}

/**
 * Index every history node, keeping a node's text only while a child still
 * needs it. Nodes that arrive during the walk are left to their own write.
 */
async function markHistory(
	ctx: GenericActionCtx<DataModel>,
	documentId: Id<"documents">,
): Promise<void> {
	const unread = new Map<string, number>();
	const known = new Set<string>();
	await eachHistoryNode(ctx, documentId, (node) => {
		known.add(node.nodeId);
		if (node.parentNodeId === null) return;
		unread.set(node.parentNodeId, (unread.get(node.parentNodeId) ?? 0) + 1);
	});

	let batch: { id: Id<"docNodes">; tokens: string[] }[] = [];
	let tokenCount = 0;
	let bytes = 0;
	const send = async () => {
		if (batch.length === 0) return;
		await ctx.runMutation(internal.files.markNodes, {
			documentId,
			nodes: batch,
		});
		batch = [];
		tokenCount = 0;
		bytes = 0;
	};

	const texts = new Map<string, string>();
	const waiting = new Map<string, Doc<"docNodes">[]>();
	const mark = async (first: Doc<"docNodes">) => {
		const ready = [first];
		for (let node = ready.pop(); node; node = ready.pop()) {
			const parent = node.parentNodeId;
			const parentText = (parent && texts.get(parent)) || "";
			const text = node.snapshot ?? applyPatch(parentText, node.patch);
			if (unread.has(node.nodeId)) texts.set(node.nodeId, text);
			if (parent !== null) {
				const left = (unread.get(parent) ?? 1) - 1;
				unread.set(parent, left);
				if (left === 0) texts.delete(parent);
			}
			ready.push(...(waiting.get(node.nodeId) ?? []));
			waiting.delete(node.nodeId);

			const { from, insert } = decodePatch(node.patch);
			const tokens = [
				...new Set(
					[
						node.patch,
						node.snapshot ?? "",
						node.writing ?? "",
						text.slice(
							Math.max(0, from - URL_REACH),
							from + insert.length + URL_REACH,
						),
					].flatMap(extractStorageTokens),
				),
			];
			if (tokens.length === 0) continue;
			const size =
				node.patch.length +
				(node.snapshot?.length ?? 0) +
				(node.writing?.length ?? 0);
			if (
				batch.length === MARK_BATCH_NODES ||
				tokenCount + tokens.length > MARK_BATCH_TOKENS ||
				bytes + size > MARK_BATCH_BYTES
			) {
				await send();
			}
			batch.push({ id: node._id, tokens });
			tokenCount += tokens.length;
			bytes += size;
		}
	};

	await eachHistoryNode(ctx, documentId, async (node) => {
		if (!known.has(node.nodeId)) return;
		const parent = node.parentNodeId;
		if (parent === null || !known.has(parent) || texts.has(parent)) {
			await mark(node);
			return;
		}
		const siblings = waiting.get(parent);
		if (siblings) siblings.push(node);
		else waiting.set(parent, [node]);
	});
	for (const [parent, orphans] of waiting) {
		waiting.delete(parent);
		for (const orphan of orphans) await mark(orphan);
	}
	await send();
}

export const markNext = internalAction({
	args: { run: v.string() },
	handler: async (ctx, args): Promise<void> => {
		const claim: {
			documentId: Id<"documents"> | null;
			cursor: string;
			last: boolean;
			complete: boolean;
		} | null = await ctx.runMutation(internal.files.claimMark, args);
		if (!claim) return;
		let complete = claim.complete;
		if (claim.documentId) {
			try {
				await markHistory(ctx, claim.documentId);
			} catch (error) {
				console.error(
					"orphanSweep: history not indexed",
					claim.documentId,
					error,
				);
				complete = false;
			}
		}
		await ctx.runMutation(internal.files.advanceMark, {
			run: args.run,
			cursor: claim.cursor,
			last: claim.last,
			complete,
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
		const result = await ctx.db.system
			.query("_storage")
			.withIndex("by_creation_time", (q) => q.lt("_creationTime", state.cutoff))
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
