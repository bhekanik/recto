import type { Nodes } from "mdast";

export function treeOf(node: Nodes): string {
	return JSON.stringify(node, (key, value) => {
		if (key === "position") return undefined;
		if (key !== "children") return value;
		return value.length === 0
			? "empty"
			: value.filter((child: Nodes) => child.type !== "text");
	});
}
