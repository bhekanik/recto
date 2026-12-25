import { normalizeMarkdown } from "@/lib/markdown";
import type { DraftRecord } from "@/lib/sync/draft-buffer";

import { ancestorChain, type DocNode, materialize } from "./materialize";
import { applyPatch } from "./patch";

export type DraftPlacement =
	| { kind: "landed"; superseded: boolean }
	| { kind: "replay"; nodeId: string }
	| { kind: "resume"; nodeId: string; baseKnown: boolean }
	| { kind: "branch"; nodeId: string };

function pathHoldsText(
	path: string[],
	markdown: string,
	nodesById: Map<string, DocNode>,
): boolean {
	const [first, ...rest] = path;
	if (first === undefined) return false;
	let text = materialize(first, nodesById);
	if (text === markdown) return true;
	for (const nodeId of rest) {
		const node = nodesById.get(nodeId);
		if (!node) return false;
		text = node.snapshot ?? applyPatch(text, node.patch);
		if (text === markdown) return true;
	}
	return false;
}

export function placeDraft(args: {
	draft: DraftRecord;
	headNodeId: string;
	nodesById: Map<string, DocNode>;
}): DraftPlacement {
	const { draft, headNodeId, nodesById } = args;
	const headUnmoved = draft.serverHeadNodeIds?.includes(headNodeId) ?? false;

	if (draft.projectionKind === "pointer" && draft.pointerNodeId) {
		if (draft.pointerNodeId === headNodeId) {
			return { kind: "landed", superseded: false };
		}
		if (nodesById.has(draft.pointerNodeId)) {
			return draft.serverHeadNodeIds === undefined || headUnmoved
				? { kind: "replay", nodeId: draft.pointerNodeId }
				: { kind: "landed", superseded: true };
		}
	}

	const spine = [...ancestorChain(headNodeId, nodesById)].reverse();
	const baseNodeId = draft.baseNodeIds?.find((id) => nodesById.has(id));
	if (baseNodeId === undefined) {
		return pathHoldsText(spine, draft.markdown, nodesById)
			? { kind: "landed", superseded: false }
			: { kind: "resume", nodeId: headNodeId, baseKnown: false };
	}

	const baseDepth = spine.indexOf(baseNodeId);
	const baseText = materialize(baseNodeId, nodesById);
	if (baseText === draft.markdown) {
		return { kind: "landed", superseded: baseDepth === -1 };
	}
	if (baseNodeId === headNodeId || headUnmoved) {
		return { kind: "resume", nodeId: baseNodeId, baseKnown: true };
	}
	if (
		baseDepth !== -1 &&
		pathHoldsText(spine.slice(baseDepth), draft.markdown, nodesById)
	) {
		return { kind: "landed", superseded: false };
	}
	if (normalizeMarkdown(baseText) === normalizeMarkdown(draft.markdown)) {
		return { kind: "landed", superseded: false };
	}
	return { kind: "branch", nodeId: baseNodeId };
}
