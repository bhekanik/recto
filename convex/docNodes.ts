import type { GenericQueryCtx } from "convex/server";
import { getDocumentSize, v } from "convex/values";
import { ownerOrigin } from "../lib/history/origin";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { syncBlobReferences } from "./blobReferences";
import { storedDocumentOwner } from "./documentSummaries";
import {
	canRebuildFrom,
	refuse,
	requireNodeFits,
	requireOwnedDocument,
	requirePatch,
	requireUserId,
	requireWritingFits,
} from "./documents";
import { indexNode } from "./nodeReferences";

const selectionValidator = v.union(
	v.object({ anchor: v.number(), head: v.number() }),
	v.null(),
);

/** Client-facing node shape (drops Convex `_id`/`_creationTime`/`documentId`). */
function toClientNode(row: Doc<"docNodes">) {
	return {
		nodeId: row.nodeId,
		parentNodeId: row.parentNodeId,
		patch: row.patch,
		snapshot: row.snapshot,
		selection: row.selection,
		origin: row.origin,
		createdAt: row.createdAt,
		writing: row.writing,
	};
}

/**
 * Append one immutable node. Idempotent on (documentId, nodeId): a retry or a
 * cross-device union re-send is a no-op; existing nodes are NEVER updated
 * (append-only, D8). Never writes currentNodeId — the pointer is a separate
 * write (documents.updateCurrentNodeId).
 */
export const append = mutation({
	args: {
		documentId: v.id("documents"),
		nodeId: v.string(),
		parentNodeId: v.union(v.string(), v.null()),
		patch: v.string(),
		snapshot: v.optional(v.string()),
		selection: selectionValidator,
		origin: v.string(),
		createdAt: v.number(),
		writing: v.optional(v.string()),
	},
	handler: async (ctx, args) => {
		const doc = await requireOwnedDocument(ctx, args.documentId);
		requireWritingFits(args.writing);
		if (args.parentNodeId === args.nodeId) {
			refuse("invalid_argument", "A node cannot be its own parent");
		}

		const existing = await ctx.db
			.query("docNodes")
			.withIndex("by_document_node", (q) =>
				q.eq("documentId", args.documentId).eq("nodeId", args.nodeId),
			)
			.unique();
		if (existing) return { nodeId: args.nodeId, duplicate: true };
		requireNodeFits(args.patch, args.snapshot);
		requirePatch(args.patch, args.snapshot);
		if (!(await canRebuildFrom(ctx, args))) {
			refuse("unknown_node", "Parent node not found");
		}

		const nodeRowId = await ctx.db.insert("docNodes", {
			documentId: args.documentId,
			nodeId: args.nodeId,
			parentNodeId: args.parentNodeId,
			patch: args.patch,
			snapshot: args.snapshot,
			selection: args.selection,
			origin: ownerOrigin(args.origin),
			createdAt: args.createdAt,
			writing: args.writing,
			offHead: true,
		});
		await indexNode(ctx, doc.userId, nodeRowId, args);
		return { nodeId: args.nodeId, duplicate: false };
	},
});

/** DAG hydration + incremental cross-device union-merge (optional sinceCreatedAt). */
export const listSince = query({
	args: {
		documentId: v.id("documents"),
		sinceCreatedAt: v.optional(v.number()),
	},
	handler: async (ctx, args) => {
		await requireOwnedDocument(ctx, args.documentId);
		const rows = await ctx.db
			.query("docNodes")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.collect();
		const since = args.sinceCreatedAt;
		const filtered =
			since !== undefined ? rows.filter((r) => r.createdAt > since) : rows;
		return filtered.map(toClientNode);
	},
});

const SETTLED_RANGE = { rows: 1_000, bytes: 2 * 1024 * 1024 };
const OPEN_RANGE = { rows: 64, bytes: 32 * 1024 };

async function requireHistoryAccess(
	ctx: GenericQueryCtx<DataModel>,
	documentId: Id<"documents">,
): Promise<void> {
	const userId = await requireUserId(ctx);
	const owner = await storedDocumentOwner(ctx, documentId);
	if (owner === null) await requireOwnedDocument(ctx, documentId);
	else if (owner !== userId) refuse("not_found", "Document not found");
}

export const newestPosition = query({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) => {
		await requireHistoryAccess(ctx, args.documentId);
		const newest = await ctx.db
			.query("docNodes")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.order("desc")
			.first();
		return newest?._creationTime ?? 0;
	},
});

export const listRange = query({
	args: {
		documentId: v.id("documents"),
		after: v.number(),
		through: v.union(v.number(), v.null()),
	},
	handler: async (ctx, args) => {
		await requireHistoryAccess(ctx, args.documentId);
		const { through } = args;
		const limit = through === null ? OPEN_RANGE : SETTLED_RANGE;
		const rows = ctx.db.query("docNodes").withIndex("by_document", (q) => {
			const start = q
				.eq("documentId", args.documentId)
				.gt("_creationTime", args.after);
			return through === null ? start : start.lte("_creationTime", through);
		});
		const nodes: ReturnType<typeof toClientNode>[] = [];
		let bytes = 0;
		let end = args.after;
		for await (const row of rows) {
			const full = nodes.length >= limit.rows || bytes >= limit.bytes;
			if (full && row._creationTime !== end) return { nodes, next: end };
			nodes.push(toClientNode(row));
			bytes += getDocumentSize(row);
			end = row._creationTime;
		}
		return { nodes, next: null };
	},
});

/**
 * Lazily create a root node for a legacy document that predates root-on-create
 * (ADR-17 #1): reuse its existing placeholder currentNodeId as the root nodeId
 * and snapshot its current markdown. Idempotent.
 */
export const ensureRoot = mutation({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) => {
		const doc = await requireOwnedDocument(ctx, args.documentId);
		const existing = await ctx.db
			.query("docNodes")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.first();
		if (existing) return { created: false, rootNodeId: doc.currentNodeId };

		const nodeRowId = await ctx.db.insert("docNodes", {
			documentId: args.documentId,
			nodeId: doc.currentNodeId,
			parentNodeId: null,
			patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
			snapshot: doc.markdown,
			selection: null,
			origin: "server",
			createdAt: Date.now(),
		});
		await syncBlobReferences(ctx, doc.userId, "node", nodeRowId, [
			JSON.stringify({ from: 0, to: 0, insert: "" }),
			doc.markdown,
		]);
		return { created: true, rootNodeId: doc.currentNodeId };
	},
});
