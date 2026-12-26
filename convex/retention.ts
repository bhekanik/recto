import type { GenericActionCtx, PaginationResult } from "convex/server";
import { v } from "convex/values";
import { isKeptDraft } from "../lib/history/origin";
import { internal } from "./_generated/api";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation } from "./_generated/server";
import { removeBlobReferences } from "./blobReferences";
import { claimSweep, readSweep, saveSweep } from "./sweepRuns";

const RETENTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30 days — generous backstop

const PRUNE_BATCH_NODES = 64;
const PRUNE_READ_RESERVE = 4 * 1024 * 1024;
/** A node can hold 512 references and each one costs a query to release. */
const PRUNE_QUERY_RESERVE = 1100;

type Node = Pick<
	Doc<"docNodes">,
	"_id" | "_creationTime" | "nodeId" | "parentNodeId" | "origin" | "createdAt"
>;

/**
 * Keep: spine + tagged-chains + protected-chains + recent + ancestors-of-kept
 * (blueprint 07 §8). `protectedNodeIds` are open review-branch heads/bases
 * (plan 014) — an open branch is a reviewer's un-actioned work, so its full
 * ancestor chain is kept exactly like a tagged version's. Returns the rest,
 * deepest first, so deleting any prefix never orphans a surviving node.
 */
function prunable(
	nodes: Node[],
	currentNodeId: string,
	protectedNodeIds: ReadonlySet<string>,
	now: number,
): Node[] {
	const byId = new Map(nodes.map((n) => [n.nodeId, n]));
	const keep = new Set<string>();
	const protect = (nodeId: string | null) => {
		let current = nodeId === null ? undefined : byId.get(nodeId);
		while (current && !keep.has(current.nodeId)) {
			keep.add(current.nodeId);
			current =
				current.parentNodeId === null
					? undefined
					: byId.get(current.parentNodeId);
		}
	};
	protect(currentNodeId);
	for (const id of protectedNodeIds) protect(id);
	for (const node of nodes) {
		const storedAt = isKeptDraft(node) ? node._creationTime : node.createdAt;
		if (storedAt >= now - RETENTION_WINDOW_MS) protect(node.nodeId);
	}

	const children = new Map<string, Node[]>();
	const breadthFirst: Node[] = [];
	for (const node of nodes) {
		const parent = node.parentNodeId;
		if (parent === null || !byId.has(parent)) {
			breadthFirst.push(node);
			continue;
		}
		const siblings = children.get(parent);
		if (siblings) siblings.push(node);
		else children.set(parent, [node]);
	}
	for (let i = 0; i < breadthFirst.length; i += 1) {
		const node = breadthFirst[i];
		for (const child of (node && children.get(node.nodeId)) ?? []) {
			breadthFirst.push(child);
		}
	}
	return breadthFirst.filter((node) => !keep.has(node.nodeId)).reverse();
}

/**
 * Scheduled retention sweep — prunes deep, abandoned, old branches while keeping
 * the live spine, every tagged node, every OPEN review branch, and everything
 * recent. Append-only-safe: it only deletes whole abandoned subtrees, never
 * rewrites a surviving node, and never orphans a snapshot a survivor depends on
 * (ancestor chains are kept).
 *
 * One document per scheduled step, so no transaction grows with the corpus, and
 * each delete batch re-checks what protects a node.
 *
 * Review-branch lifecycle (plan 014):
 * - OPEN branches are protected — their head + base ancestor chains join the
 *   keep-set, so a reviewer's un-actioned work survives however idle it is.
 * - CLOSED (accepted/rejected) `reviewBranches` rows are GC'd once `updatedAt`
 *   ages past the retention window. Their nodes carry no protection (rejected
 *   nodes never had any; accepted content lives on the owner's spine via the
 *   review-accept merge node), so the node prune below reclaims the abandoned
 *   subtree naturally.
 */
export const sweep = internalMutation({
	args: {},
	handler: async (ctx) => {
		const run = await claimSweep(ctx, "retentionSweep", Date.now());
		if (!run) return { started: false };
		await ctx.scheduler.runAfter(0, internal.retention.sweepNext, { run });
		return { started: true };
	},
});

export const claimDocument = internalMutation({
	args: { run: v.string() },
	handler: async (ctx, args) => {
		const state = await readSweep(ctx, "retentionSweep", args.run);
		if (!state) return null;
		if (state.documentsDone) {
			await saveSweep(ctx, "retentionSweep", state, true);
			return null;
		}
		const result = await ctx.db
			.query("documents")
			.paginate({ numItems: 1, cursor: state.cursor });
		await saveSweep(ctx, "retentionSweep", {
			...state,
			cursor: result.continueCursor,
			documentsDone: result.isDone,
		});
		return { documentId: result.page[0]?._id ?? null };
	},
});

export const readProtected = internalMutation({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) => {
		const document = await ctx.db.get(args.documentId);
		if (!document) return null;
		const now = Date.now();
		const branches = await ctx.db
			.query("reviewBranches")
			.withIndex("by_document", (q) => q.eq("documentId", document._id))
			.collect();
		for (const branch of branches) {
			if (
				branch.status !== "open" &&
				branch.updatedAt < now - RETENTION_WINDOW_MS
			) {
				await ctx.db.delete(branch._id);
			}
		}
		const versions = await ctx.db
			.query("versions")
			.withIndex("by_document", (q) => q.eq("documentId", document._id))
			.collect();
		return {
			currentNodeId: document.currentNodeId,
			protectedNodeIds: [
				...versions.map((version) => version.nodeId),
				...branches
					.filter((branch) => branch.status === "open")
					.flatMap((branch) => [branch.headNodeId, branch.baseNodeId]),
			],
		};
	},
});

/**
 * Delete a deepest-first batch of abandoned nodes, as many as one transaction
 * can read and delete; the caller sends the rest again. Stops, deleting nothing
 * further, if the head, a version or an open branch now points into it, or if a
 * node has gained a child since the history was read.
 */
export const prune = internalMutation({
	args: {
		documentId: v.id("documents"),
		ids: v.array(v.id("docNodes")),
	},
	handler: async (ctx, args) => {
		const stopped = { handled: 0, stop: true };
		const document = await ctx.db.get(args.documentId);
		if (!document) return stopped;
		const nodes = [];
		const before = (await ctx.meta.getTransactionMetrics()).bytesRead.used;
		for (const id of args.ids) {
			const { bytesRead } = await ctx.meta.getTransactionMetrics();
			const deletes = bytesRead.used - before;
			if (
				nodes.length > 0 &&
				bytesRead.remaining - deletes < PRUNE_READ_RESERVE
			) {
				break;
			}
			nodes.push(await ctx.db.get(id));
		}
		const batch = new Set(nodes.flatMap((node) => node?.nodeId ?? []));
		if (batch.has(document.currentNodeId)) return stopped;
		const versions = await ctx.db
			.query("versions")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.collect();
		if (versions.some((version) => batch.has(version.nodeId))) return stopped;
		const branches = await ctx.db
			.query("reviewBranches")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.collect();
		if (
			branches.some(
				(branch) =>
					branch.status === "open" &&
					(batch.has(branch.headNodeId) || batch.has(branch.baseNodeId)),
			)
		) {
			return stopped;
		}

		let handled = 0;
		for (const node of nodes) {
			const metrics = await ctx.meta.getTransactionMetrics();
			if (
				handled > 0 &&
				(metrics.databaseQueries.remaining < PRUNE_QUERY_RESERVE ||
					metrics.bytesRead.remaining < PRUNE_READ_RESERVE)
			) {
				break;
			}
			if (node) {
				const child = await ctx.db
					.query("docNodes")
					.withIndex("by_document_parent", (q) =>
						q.eq("documentId", args.documentId).eq("parentNodeId", node.nodeId),
					)
					.first();
				if (child) return { handled, stop: true };
				await removeBlobReferences(ctx, "node", node._id);
				await ctx.db.delete(node._id);
			}
			handled += 1;
		}
		return { handled, stop: false };
	},
});

async function pruneDocument(
	ctx: GenericActionCtx<DataModel>,
	documentId: Id<"documents">,
): Promise<void> {
	const document: {
		currentNodeId: string;
		protectedNodeIds: string[];
	} | null = await ctx.runMutation(internal.retention.readProtected, {
		documentId,
	});
	if (!document) return;
	const nodes: Node[] = [];
	let cursor: string | null = null;
	for (;;) {
		const result: PaginationResult<Doc<"docNodes">> = await ctx.runQuery(
			internal.sweepRuns.historyPage,
			{ documentId, cursor },
		);
		for (const node of result.page) {
			nodes.push({
				_id: node._id,
				_creationTime: node._creationTime,
				nodeId: node.nodeId,
				parentNodeId: node.parentNodeId,
				origin: node.origin,
				createdAt: node.createdAt,
			});
		}
		if (result.isDone) break;
		cursor = result.continueCursor;
	}

	const doomed = prunable(
		nodes,
		document.currentNodeId,
		new Set(document.protectedNodeIds),
		Date.now(),
	);
	let start = 0;
	while (start < doomed.length) {
		const ids = doomed
			.slice(start, start + PRUNE_BATCH_NODES)
			.map((node) => node._id);
		const result: { handled: number; stop: boolean } = await ctx.runMutation(
			internal.retention.prune,
			{ documentId, ids },
		);
		if (result.stop) return;
		start += result.handled;
	}
}

export const sweepNext = internalAction({
	args: { run: v.string() },
	handler: async (ctx, args): Promise<void> => {
		const claim: { documentId: Id<"documents"> | null } | null =
			await ctx.runMutation(internal.retention.claimDocument, args);
		if (!claim) return;
		if (claim.documentId) {
			try {
				await pruneDocument(ctx, claim.documentId);
			} catch (error) {
				console.error("retention: document skipped", claim.documentId, error);
			}
		}
		await ctx.scheduler.runAfter(0, internal.retention.sweepNext, args);
	},
});
