import type { GenericActionCtx, PaginationResult } from "convex/server";
import { internal } from "./_generated/api";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { utf8Length } from "./documents";
import { childText, nodeTokens } from "./nodeReferences";

type ActionCtx = Pick<GenericActionCtx<DataModel>, "runQuery" | "runMutation">;

const MARK_BATCH_NODES = 64;
const MARK_BATCH_TOKENS = 1000;
const MARK_BATCH_BYTES = 4 * 1024 * 1024;
const TEXT_CACHE_BYTES = 8 * 1024 * 1024;
const MAX_ANCESTORS = 10_000;

function textCache() {
	const texts = new Map<string, string>();
	let bytes = 0;
	const drop = (nodeId: string) => {
		const text = texts.get(nodeId);
		if (text === undefined) return;
		texts.delete(nodeId);
		bytes -= text.length * 2;
	};
	const keep = (nodeId: string, text: string) => {
		drop(nodeId);
		texts.set(nodeId, text);
		bytes += text.length * 2;
		for (const oldest of texts.keys()) {
			if (bytes <= TEXT_CACHE_BYTES) break;
			drop(oldest);
		}
	};
	const read = (nodeId: string) => {
		const text = texts.get(nodeId);
		if (text !== undefined) keep(nodeId, text);
		return text;
	};
	return { keep, read };
}

export async function markHistory(
	ctx: ActionCtx,
	documentId: Id<"documents">,
): Promise<void> {
	const texts = textCache();

	const textOf = async (nodeId: string): Promise<string> => {
		const path: string[] = [];
		let text = "";
		let next: string | null = nodeId;
		while (next !== null) {
			const cached = texts.read(next);
			if (cached !== undefined) {
				text = cached;
				break;
			}
			const step: { nodeIds: string[]; next: string | null } =
				await ctx.runQuery(internal.sweepRuns.ancestry, {
					documentId,
					nodeId: next,
				});
			next = step.next;
			for (const id of step.nodeIds) {
				const known = path.length > 0 ? texts.read(id) : undefined;
				if (known !== undefined) {
					text = known;
					next = null;
					break;
				}
				if (path.length === MAX_ANCESTORS) throw new Error("History too deep");
				path.push(id);
			}
		}
		path.reverse();
		for (let start = 0; start < path.length; ) {
			const rows: Pick<Doc<"docNodes">, "patch" | "snapshot">[] =
				await ctx.runQuery(internal.sweepRuns.historyNodes, {
					documentId,
					nodeIds: path.slice(start, start + MARK_BATCH_NODES),
				});
			for (const row of rows) text = row.snapshot ?? childText(text, row.patch);
			start += rows.length;
		}
		texts.keep(nodeId, text);
		return text;
	};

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

	const mark = async (node: Doc<"docNodes">) => {
		const parentText =
			node.snapshot !== undefined || node.parentNodeId === null
				? ""
				: await textOf(node.parentNodeId);
		const text = node.snapshot ?? childText(parentText, node.patch);
		texts.keep(node.nodeId, text);
		const tokens = nodeTokens(node, text);
		if (tokens.length === 0) return;
		const size =
			utf8Length(node.patch) +
			utf8Length(node.snapshot ?? "") +
			utf8Length(node.writing ?? "");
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
	};

	let cursor: string | null = null;
	for (;;) {
		const result: PaginationResult<Doc<"docNodes">> = await ctx.runQuery(
			internal.sweepRuns.historyPage,
			{ documentId, cursor },
		);
		for (const node of result.page) await mark(node);
		if (result.isDone) break;
		cursor = result.continueCursor;
	}
	await send();
}
