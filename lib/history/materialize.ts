import { applyPatch } from "./patch";

export type DocNodeSelection = { anchor: number; head: number } | null;

/** A materializable undo-tree node (mirrors the docNodes row shape). */
export type DocNode = {
	nodeId: string;
	parentNodeId: string | null;
	patch: string;
	snapshot?: string;
	selection?: DocNodeSelection;
	origin?: string;
	createdAt?: number;
	/** Explicit writing state (alternatives, ghosts) for this node's text. */
	writing?: string;
};

/** The nodes that hold a node's text, from its nearest snapshot down to it. */
function textChain(
	targetNodeId: string,
	nodesById: Map<string, DocNode>,
): DocNode[] {
	const chain: DocNode[] = [];
	let current = nodesById.get(targetNodeId);
	while (current) {
		chain.unshift(current);
		if (current.snapshot != null) break; // reached a snapshot base
		if (current.parentNodeId == null) break; // reached root
		current = nodesById.get(current.parentNodeId);
	}
	return chain;
}

/**
 * Reconstruct the canonical Markdown at a node: walk up to the nearest ancestor
 * carrying a `snapshot`, then replay each `patch` forward down to the target
 * (blueprint 03 §4.3, 07 §5.1). Text built without a missing ancestor is wrong;
 * `readText` does not return it.
 */
export function materialize(
	targetNodeId: string,
	nodesById: Map<string, DocNode>,
): string {
	const chain = textChain(targetNodeId, nodesById);
	const base = chain[0];
	if (!base) throw new Error(`Unknown node: ${targetNodeId}`);

	let markdown = base.snapshot ?? "";
	for (let i = 1; i < chain.length; i++) {
		const node = chain[i];
		if (node) markdown = applyPatch(markdown, node.patch);
	}
	return markdown;
}

/** The exact text at a node, or null when a part of its history is missing. */
export function readText(
	nodeId: string,
	nodesById: Map<string, DocNode>,
): string | null {
	const base = textChain(nodeId, nodesById)[0];
	if (!base) return null;
	if (base.snapshot == null && base.parentNodeId != null) return null;
	try {
		return materialize(nodeId, nodesById);
	} catch {
		return null;
	}
}

/** Build a nodeId → node map from a flat node list. */
export function indexNodes(nodes: DocNode[]): Map<string, DocNode> {
	return new Map(nodes.map((n) => [n.nodeId, n]));
}

/**
 * Union-merge two append-only node sets by nodeId (blueprint 07 §7, ADR-10).
 * Two copies of a node differ only when the server stored the full text of a
 * node whose parent was gone (ADR-42). The copy with that text stays.
 */
export function unionMerge(a: DocNode[], b: DocNode[]): DocNode[] {
	const map = new Map<string, DocNode>();
	for (const node of [...a, ...b]) {
		if (map.get(node.nodeId)?.snapshot == null) map.set(node.nodeId, node);
	}
	return [...map.values()];
}

/** Children adjacency (parentNodeId → child nodeIds), for the visualizer tree. */
export function childrenByParent(
	nodes: DocNode[],
): Map<string | null, string[]> {
	const map = new Map<string | null, string[]>();
	const sorted = [...nodes].sort(
		(a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0),
	);
	for (const node of sorted) {
		const list = map.get(node.parentNodeId) ?? [];
		list.push(node.nodeId);
		map.set(node.parentNodeId, list);
	}
	return map;
}

/** Every node, parents first. A node whose parent is gone is a root (ADR-42). */
export function flattenTree<Node extends DocNode>(
	nodes: Node[],
): { node: Node; depth: number }[] {
	const children = childrenByParent(nodes);
	const byId = new Map(nodes.map((node) => [node.nodeId, node]));
	const rows: { node: Node; depth: number }[] = [];
	const waiting = [...children]
		.filter(([parentId]) => parentId === null || !byId.has(parentId))
		.flatMap(([, ids]) => ids.map((id) => ({ id, depth: 0 })))
		.reverse();
	for (let next = waiting.pop(); next; next = waiting.pop()) {
		const { id, depth } = next;
		const node = byId.get(id);
		if (!node) continue;
		rows.push({ node, depth });
		const kids = [...(children.get(id) ?? []).entries()].reverse();
		for (const [i, kid] of kids) {
			waiting.push({ id: kid, depth: i === 0 ? depth : depth + 1 });
		}
	}
	return rows;
}

/** The set of nodeIds on the path from root to the given node (the live spine). */
export function ancestorChain(
	nodeId: string,
	nodesById: Map<string, DocNode>,
): Set<string> {
	const chain = new Set<string>();
	let current: DocNode | undefined = nodesById.get(nodeId);
	while (current) {
		chain.add(current.nodeId);
		if (current.parentNodeId == null) break;
		current = nodesById.get(current.parentNodeId);
	}
	return chain;
}

/** Distance (depth) of a node from the root, for indentation in the tree view. */
export function depthOf(
	nodeId: string,
	nodesById: Map<string, DocNode>,
): number {
	let depth = 0;
	let current = nodesById.get(nodeId);
	while (current?.parentNodeId != null) {
		depth += 1;
		current = nodesById.get(current.parentNodeId);
	}
	return depth;
}
