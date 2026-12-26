import { normalizeMarkdown } from "@/lib/markdown";
import type { DraftRecord } from "@/lib/sync/draft-buffer";

import { ancestorChain, type DocNode, readText } from "./materialize";
import { isSuggestionOrigin } from "./origin";
import { applyPatch } from "./patch";

export type DraftPlacement =
	| { kind: "landed"; superseded: false }
	| { kind: "landed"; superseded: true; nodeId: string }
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
	let text = readText(first, nodesById);
	if (text === markdown) return true;
	for (const nodeId of rest) {
		const node = nodesById.get(nodeId);
		if (!node) return false;
		text =
			node.snapshot ?? (text === null ? null : applyPatch(text, node.patch));
		if (text === markdown) return true;
	}
	return false;
}

/** What reopening a document did with unsent text that the server had passed. */
export type DraftConflict =
	| { kind: "in-history"; nodeId: string }
	| { kind: "restored" };

export function placeDraft(args: {
	draft: DraftRecord;
	headNodeId: string;
	nodesById: Map<string, DocNode>;
	headHasOtherText?: boolean;
}): DraftPlacement {
	const { draft, headNodeId, nodesById, headHasOtherText = false } = args;
	const { baseNodeIds = [], serverHeadNodeIds = [] } = draft;
	const headUnmoved = serverHeadNodeIds.includes(headNodeId);
	const isSuggestion = (nodeId: string) =>
		nodeId !== headNodeId && isSuggestionOrigin(nodesById.get(nodeId)?.origin);

	if (draft.projectionKind === "pointer" && draft.pointerNodeId) {
		const isAtTarget = draft.pointerNodeId === headNodeId;
		const mayStillMove = serverHeadNodeIds.some((id) => !nodesById.has(id));
		if (isSuggestion(draft.pointerNodeId)) {
			return { kind: "landed", superseded: false };
		}
		if (isAtTarget && (headHasOtherText || !mayStillMove)) {
			return { kind: "landed", superseded: false };
		}
		if (readText(draft.pointerNodeId, nodesById) !== null) {
			return headUnmoved && !headHasOtherText
				? { kind: "replay", nodeId: draft.pointerNodeId }
				: { kind: "landed", superseded: true, nodeId: draft.pointerNodeId };
		}
	}

	const spine = [...ancestorChain(headNodeId, nodesById)].reverse();
	const baseIndex = baseNodeIds.findIndex(
		(id) => id === headNodeId || nodesById.has(id),
	);
	const baseNodeId = baseNodeIds[baseIndex];
	const baseText =
		baseNodeId === undefined ? null : readText(baseNodeId, nodesById);
	if (baseNodeId === undefined || baseText === null) {
		return pathHoldsText(spine, draft.markdown, nodesById)
			? { kind: "landed", superseded: false }
			: { kind: "resume", nodeId: headNodeId, baseKnown: false };
	}

	const baseDepth = spine.indexOf(baseNodeId);
	if (baseText === draft.markdown) {
		return baseDepth === -1
			? { kind: "landed", superseded: true, nodeId: baseNodeId }
			: { kind: "landed", superseded: false };
	}
	const baseLandedSince = baseIndex < baseNodeIds.length - 1;
	const wasUndoneElsewhere =
		baseLandedSince && !serverHeadNodeIds.slice(1).includes(headNodeId);
	if (
		baseNodeId === headNodeId ||
		(headUnmoved && !wasUndoneElsewhere && !headHasOtherText)
	) {
		return isSuggestion(baseNodeId)
			? { kind: "resume", nodeId: headNodeId, baseKnown: false }
			: { kind: "resume", nodeId: baseNodeId, baseKnown: true };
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
