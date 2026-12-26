import type { Mark, Node, ResolvedPos } from "@milkdown/prose/model";
import type { EditorState } from "@milkdown/prose/state";

type Edge = "from" | "to";

function endOfRun(mark: Mark, $at: ResolvedPos, step: 1 | -1): number {
	const { parent } = $at;
	let index = step === 1 ? $at.index() : $at.indexAfter() - 1;
	let at = $at.posAtIndex(step === 1 ? index : index + 1);
	for (
		let node = parent.maybeChild(index);
		node && mark.isInSet(node.marks);
		node = parent.maybeChild(index)
	) {
		at += step * node.nodeSize;
		index += step;
	}
	return at;
}

function marksAt($at: ResolvedPos, edge: Edge, other: number): Mark[] {
	const inside = edge === "from" ? $at.nodeAfter : $at.nodeBefore;
	const outside = edge === "from" ? $at.nodeBefore : $at.nodeAfter;
	return (inside?.marks ?? []).filter((mark) => {
		if (outside && mark.isInSet(outside.marks)) return true;
		return edge === "from"
			? endOfRun(mark, $at, 1) > other
			: endOfRun(mark, $at, -1) < other;
	});
}

export function withMarkedSelection(
	{ tr, selection, doc, schema }: EditorState,
	[open, close]: readonly [string, string],
): Node | null {
	if (selection.ranges.length !== 1) return null;
	const { from, to } = selection;
	const sentinel = (text: string, at: number, edge: Edge, other: number) => {
		const $at = doc.resolve(at);
		return $at.parent.inlineContent
			? schema.text(text, marksAt($at, edge, other))
			: (schema.nodes.paragraph?.create(null, schema.text(text)) ?? []);
	};
	return tr
		.insert(to, sentinel(close, to, "to", from))
		.insert(from, sentinel(open, from, "from", to)).doc;
}
