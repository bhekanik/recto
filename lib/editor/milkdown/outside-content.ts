import { Fragment, type Node, Slice } from "@milkdown/prose/model";
import type { Transaction } from "@milkdown/prose/state";

import { isSafeImageUrl, isSafeLinkUrl } from "@/lib/export/sanitize";

export function isLiveLink(href: string): boolean {
	return isSafeLinkUrl(href, document.baseURI);
}

export function isLiveImage(src: string): boolean {
	return isSafeImageUrl(src, document.baseURI);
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
			if (node.type.name === "image" && !isLiveImage(node.attrs.src)) return;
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

export function sliceToInsert({ content }: Node): Slice {
	const joins = (block: Node | null) => block?.type.name === "paragraph";
	return new Slice(
		content,
		joins(content.firstChild) ? 1 : 0,
		joins(content.lastChild) ? 1 : 0,
	);
}

export function plainTextOf({ content }: Slice): string {
	return content.textBetween(0, content.size, "\n", ({ type }) =>
		type.name === "hardbreak" ? "\n" : "",
	);
}

function isProse({ isTextblock, type }: Node): boolean {
	return isTextblock && !type.spec.code;
}

export function trimSpacesAround(
	tr: Transaction,
	from: number,
	to: number,
	{ openStart, openEnd }: Slice,
): Transaction {
	const $from = tr.doc.resolve(from);
	const $to = tr.doc.resolve(to);
	if (openEnd === 0 && isProse($to.parent)) {
		const after = $to.parent.textBetween(
			$to.parentOffset,
			$to.parent.content.size,
			"",
			"\ufffc",
		);
		tr.delete(to, to + after.length - after.trimStart().length);
	}
	if (openStart === 0 && isProse($from.parent)) {
		const before = $from.parent.textBetween(
			0,
			$from.parentOffset,
			"",
			"\ufffc",
		);
		tr.delete(from - (before.length - before.trimEnd().length), from);
	}
	return tr;
}
