import type { GenericQueryCtx } from "convex/server";
import { ConvexError, getDocumentSize } from "convex/values";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { materialize } from "./history";

type QueryCtx = Pick<GenericQueryCtx<DataModel>, "db"> & {
	meta: Pick<GenericQueryCtx<DataModel>["meta"], "getTransactionMetrics">;
};
type HistoryNode = Doc<"docNodes">;

const LOOKAHEAD_NODES = 4;
const MAX_PATH_NODES = 16_000;
const BYTES_KEPT_FOR_CALLER = 5 * 1024 * 1024;
const QUERIES_KEPT_FOR_CALLER = 2_000;

export class HistoryTooLongError extends ConvexError<{
	code: "review_history_too_long";
	message: string;
}> {
	constructor(message: string) {
		super({ code: "review_history_too_long", message });
	}
}

/**
 * Reads single nodes of one document's history and the way up from them, never
 * the whole history (ADR-49). A node and its parent are usually neighbours among
 * the nodes of one author, so the way up is one range read that jumps when they
 * are not.
 */
export class HistoryPath {
	private readonly nodes = new Map<string, HistoryNode | null>();

	private constructor(
		private readonly ctx: QueryCtx,
		private readonly documentId: Id<"documents">,
		private bytesLeft: number,
		private queriesLeft: number,
	) {}

	static async open(
		ctx: QueryCtx,
		documentId: Id<"documents">,
	): Promise<HistoryPath> {
		const { bytesRead, databaseQueries } =
			await ctx.meta.getTransactionMetrics();
		return new HistoryPath(
			ctx,
			documentId,
			bytesRead.remaining - BYTES_KEPT_FOR_CALLER,
			databaseQueries.remaining - QUERIES_KEPT_FOR_CALLER,
		);
	}

	add(node: HistoryNode): void {
		this.nodes.set(node.nodeId, node);
	}

	async node(nodeId: string): Promise<HistoryNode | null> {
		const known = this.nodes.get(nodeId);
		if (known !== undefined) return known;
		this.spendQuery();
		const node = await this.ctx.db
			.query("docNodes")
			.withIndex("by_document_node", (q) =>
				q.eq("documentId", this.documentId).eq("nodeId", nodeId),
			)
			.unique();
		if (node) this.keep(node);
		else this.nodes.set(nodeId, null);
		return node;
	}

	/** The node, its parent and so on, up to the root or a missing ancestor. */
	async *up(nodeId: string): AsyncGenerator<HistoryNode, void, void> {
		let current = await this.node(nodeId);
		let older: AsyncIterator<HistoryNode> | null = null;
		try {
			for (let count = 1; current; count++) {
				if (count > MAX_PATH_NODES) this.refuse();
				yield current;
				const { parentNodeId } = current;
				if (parentNodeId === null) return;
				older ??= this.nodes.has(parentNodeId)
					? null
					: this.olderBySameAuthor(current);
				for (
					let ahead = 0;
					older && ahead < LOOKAHEAD_NODES && !this.nodes.has(parentNodeId);
					ahead++
				) {
					const next = await older.next();
					if (next.done) break;
					this.keep(next.value);
				}
				if (!this.nodes.has(parentNodeId)) {
					await older?.return?.();
					older = null;
				}
				current = await this.node(parentNodeId);
			}
		} finally {
			await older?.return?.();
		}
	}

	/** The node's text, or null when part of its history is missing or broken. */
	async text(nodeId: string): Promise<string | null> {
		const chain: HistoryNode[] = [];
		for await (const node of this.up(nodeId)) {
			chain.push(node);
			if (node.snapshot !== undefined) break;
		}
		try {
			return materialize(nodeId, chain);
		} catch {
			return null;
		}
	}

	/** Whether a child of the node that `matches`, stored at or after `since`. */
	async hasChild(
		nodeId: string,
		since: number,
		matches: (node: HistoryNode) => boolean,
	): Promise<boolean> {
		this.spendQuery();
		const children = this.ctx.db
			.query("docNodes")
			.withIndex("by_document_parent", (q) =>
				q
					.eq("documentId", this.documentId)
					.eq("parentNodeId", nodeId)
					.gte("_creationTime", since),
			);
		for await (const child of children) {
			this.keep(child);
			if (matches(child)) return true;
		}
		return false;
	}

	async hasWriting(): Promise<boolean> {
		this.spendQuery();
		const node = await this.ctx.db
			.query("docNodes")
			.withIndex("by_document_writing", (q) =>
				q.eq("documentId", this.documentId).gt("writing", undefined),
			)
			.first();
		if (node) this.keep(node);
		return node !== null;
	}

	private olderBySameAuthor(node: HistoryNode): AsyncIterator<HistoryNode> {
		this.spendQuery();
		return this.ctx.db
			.query("docNodes")
			.withIndex("by_author_document", (q) =>
				q
					.eq("authorUserId", node.authorUserId)
					.eq("documentId", this.documentId)
					.lt("_creationTime", node._creationTime),
			)
			.order("desc")
			[Symbol.asyncIterator]();
	}

	private keep(node: HistoryNode): void {
		this.nodes.set(node.nodeId, node);
		this.bytesLeft -= getDocumentSize(node);
		if (this.bytesLeft < 0) this.refuse();
	}

	private spendQuery(): void {
		this.queriesLeft -= 1;
		if (this.queriesLeft < 0) this.refuse();
	}

	private refuse(): never {
		throw new HistoryTooLongError(
			"Recto can't load this draft because its history is too long. Copy your text to keep it.",
		);
	}
}
