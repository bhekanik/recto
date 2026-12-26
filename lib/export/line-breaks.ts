import type { BlockContent, Root as MdastRoot } from "mdast";
import { SKIP, visit } from "unist-util-visit";

const LINE_BREAK = /^<br\s*\/?>$/i;
const HOLDS_BLOCKS = new Set([
	"root",
	"blockquote",
	"listItem",
	"footnoteDefinition",
]);

/** `<br>` is the dialect's line break in a table cell (blueprint 06 §4.1). */
export function htmlLineBreaks() {
	return (tree: MdastRoot) => {
		visit(tree, "html", (node, index, parent) => {
			if (!parent || index === undefined) return;
			if (!LINE_BREAK.test(node.value.trim())) return;
			const line: BlockContent = {
				type: "paragraph",
				children: [{ type: "break" }],
			};
			parent.children[index] = HOLDS_BLOCKS.has(parent.type)
				? line
				: { type: "break" };
			return SKIP;
		});
	};
}
