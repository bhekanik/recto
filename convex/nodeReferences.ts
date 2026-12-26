import type { GenericMutationCtx } from "convex/server";
import { getDocumentSize } from "convex/values";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { syncBlobTokens } from "./blobReferences";
import { parsePatch } from "./history";
import { extractStorageTokens } from "./storageTokens";
import { markSweepIncomplete } from "./sweepRuns";

type MutationCtx = GenericMutationCtx<DataModel>;
type HistoryNode = Pick<
	Doc<"docNodes">,
	"documentId" | "nodeId" | "parentNodeId" | "patch" | "snapshot" | "writing"
>;

const URL_REACH = 512;
const REBUILD_NODES = 200;
const REBUILD_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_LENGTH = 2_000_000;

function readPatch(patch: string) {
	const change = parsePatch(patch, Number.MAX_SAFE_INTEGER);
	if (!change) throw new Error("Malformed patch");
	return change;
}

export function childText(parentText: string, patch: string): string {
	const { from, to, insert } = readPatch(patch);
	const text = parentText.slice(0, from) + insert + parentText.slice(to);
	if (text.length > MAX_TEXT_LENGTH) throw new Error("History text too large");
	return text;
}

const detached = (strings: string[]): string[] =>
	JSON.parse(JSON.stringify(strings));

export function nodeTokens(
	node: Pick<HistoryNode, "patch" | "snapshot" | "writing">,
	text: string | null,
): string[] {
	const texts = [node.patch, node.snapshot ?? "", node.writing ?? ""];
	if (node.snapshot === undefined && text !== null) {
		const { from, insert } = readPatch(node.patch);
		texts.push(
			text.slice(
				Math.max(0, from - URL_REACH),
				from + insert.length + URL_REACH,
			),
		);
	}
	return detached([...new Set(texts.flatMap(extractStorageTokens))]);
}

function agrees(text: string, patch: string): boolean {
	const change = parsePatch(patch, Number.MAX_SAFE_INTEGER);
	return (
		change !== null &&
		change.insert !== "" &&
		text.startsWith(change.insert, change.from)
	);
}

async function rebuild(
	ctx: MutationCtx,
	node: HistoryNode,
): Promise<string | null> {
	const patches = [node.patch];
	let text = "";
	let bytes = 0;
	let parentNodeId = node.parentNodeId;
	while (parentNodeId !== null) {
		if (patches.length > REBUILD_NODES || bytes > REBUILD_BYTES) return null;
		const nodeId: string = parentNodeId;
		const parent = await ctx.db
			.query("docNodes")
			.withIndex("by_document_node", (q) =>
				q.eq("documentId", node.documentId).eq("nodeId", nodeId),
			)
			.unique();
		if (!parent) return null;
		if (parent.snapshot !== undefined) {
			text = parent.snapshot;
			break;
		}
		bytes += getDocumentSize(parent);
		patches.push(parent.patch);
		parentNodeId = parent.parentNodeId;
	}
	try {
		return patches.reduceRight(childText, text);
	} catch {
		return null;
	}
}

export async function indexNode(
	ctx: MutationCtx,
	ownerUserId: string,
	rowId: Id<"docNodes">,
	node: HistoryNode,
	text?: string,
	{ isTextExact = false } = {},
): Promise<void> {
	const child = await ctx.db
		.query("docNodes")
		.withIndex("by_document_parent", (q) =>
			q.eq("documentId", node.documentId).eq("parentNodeId", node.nodeId),
		)
		.first();
	const known =
		node.snapshot ??
		(text !== undefined && (isTextExact || agrees(text, node.patch))
			? text
			: await rebuild(ctx, node));
	if (known === null || child) {
		await markSweepIncomplete(ctx, "orphanSweep", node.documentId);
	}
	await syncBlobTokens(
		ctx,
		ownerUserId,
		"node",
		rowId,
		nodeTokens(node, known),
	);
}
