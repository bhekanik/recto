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

/** The node, its parent and so on. It stops at a node that it already passed. */
export function* pathUp<Node extends DocNode>(
	nodeId: string,
	nodesById: Map<string, Node>,
): Generator<Node, void, void> {
	const seen = new Set<string>();
	let current = nodesById.get(nodeId);
	while (current && !seen.has(current.nodeId)) {
		seen.add(current.nodeId);
		yield current;
		if (current.parentNodeId == null) return;
		current = nodesById.get(current.parentNodeId);
	}
}

/** The nodes that hold a node's text, from its nearest snapshot down to it. */
function textChain(
	targetNodeId: string,
	nodesById: Map<string, DocNode>,
): DocNode[] {
	const chain: DocNode[] = [];
	for (const node of pathUp(targetNodeId, nodesById)) {
		chain.push(node);
		if (node.snapshot != null) break;
	}
	return chain.reverse();
}

/**
 * Reconstruct the canonical Markdown at a node: walk up to the nearest ancestor
 * carrying a `snapshot`, then replay each `patch` forward down to the target
 * (blueprint 03 §4.3, 07 §5.1). Throws when an ancestor is missing: text rebuilt
 * without it would be wrong.
 */
export function materialize(
	targetNodeId: string,
	nodesById: Map<string, DocNode>,
): string {
	const chain = textChain(targetNodeId, nodesById);
	const base = chain[0];
	if (!base) throw new Error(`Unknown node: ${targetNodeId}`);
	if (base.snapshot == null && base.parentNodeId != null) {
		throw new Error(`Missing ancestor: ${base.parentNodeId}`);
	}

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
	try {
		return materialize(nodeId, nodesById);
	} catch {
		return null;
	}
}

/** Whether a node is loaded, and its text cannot be read. */
export function isTextLost(
	nodeId: string,
	nodesById: Map<string, DocNode>,
): boolean {
	return nodesById.has(nodeId) && readText(nodeId, nodesById) === null;
}

/** Build a nodeId → node map from a flat node list. */
export function indexNodes(nodes: DocNode[]): Map<string, DocNode> {
	return new Map(nodes.map((n) => [n.nodeId, n]));
}

/**
 * Union-merge two append-only node sets by nodeId (blueprint 07 §7, ADR-10).
 * The first copy of a node stays, so the server's goes first. A later copy
 * replaces it only when it adds the full text (ADR-42).
 */
export function unionMerge(a: DocNode[], b: DocNode[]): DocNode[] {
	const map = new Map<string, DocNode>();
	for (const node of [...a, ...b]) {
		const known = map.get(node.nodeId);
		if (!known || (known.snapshot == null && node.snapshot != null)) {
			map.set(node.nodeId, node);
		}
	}
	return [...map.values()];
}

/** Whether two histories hold the same nodes with the same text. */
export function isSameHistory(a: DocNode[], b: DocNode[]): boolean {
	return (
		a.length === b.length &&
		a.every((node, i) => {
			const other = b[i];
			return (
				node === other ||
				(node.nodeId === other?.nodeId &&
					node.parentNodeId === other.parentNodeId &&
					node.patch === other.patch &&
					node.snapshot === other.snapshot &&
					node.origin === other.origin &&
					node.createdAt === other.createdAt &&
					node.writing === other.writing)
			);
		})
	);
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
	for (const node of pathUp(nodeId, nodesById)) chain.add(node.nodeId);
	return chain;
}

/** Distance (depth) of a node from the root, for indentation in the tree view. */
export function depthOf(
	nodeId: string,
	nodesById: Map<string, DocNode>,
): number {
	return Math.max(0, ancestorChain(nodeId, nodesById).size - 1);
}
