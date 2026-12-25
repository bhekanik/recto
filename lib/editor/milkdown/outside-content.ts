import { Fragment, type Node, Slice } from "@milkdown/prose/model";

import { isSafeLinkUrl } from "@/lib/export/sanitize";

export function isLiveLink(href: string): boolean {
	return isSafeLinkUrl(href, document.baseURI);
}

export function withoutUnsafeContent(slice: Slice): Slice {
	const clean = (fragment: Fragment): Fragment => {
		const kept: Node[] = [];
		fragment.forEach((node) => {
			if (node.type.name === "html") {
				const { value } = node.attrs;
				if (value) kept.push(node.type.schema.text(value));
				return;
			}
			const marked = node.mark(
				node.marks.filter(
					({ type, attrs }) => type.name !== "link" || isLiveLink(attrs.href),
				),
			);
			kept.push(marked.isLeaf ? marked : marked.copy(clean(marked.content)));
		});
		return Fragment.fromArray(kept);
	};
	return new Slice(clean(slice.content), slice.openStart, slice.openEnd);
}

export function sliceToInsert({ content, childCount }: Node): Slice {
	const joins = (block: Node | null) =>
		block?.type.name === "paragraph" ||
		(childCount === 1 && block?.type.name === "heading");
	return new Slice(
		content,
		joins(content.firstChild) ? 1 : 0,
		joins(content.lastChild) ? 1 : 0,
	);
}
