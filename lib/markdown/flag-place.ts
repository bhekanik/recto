import { findFlagsInMdast, flagInsertion, stripFlagsFromMdast } from "./flags";
import { parseMarkdown } from "./parse";
import { treeOf } from "./tree-shape";
import { lettersEnd, placesAfter, readVisibleText } from "./visible-text";

function shapeWithoutFlags(markdown: string): { flags: number; shape: string } {
	const root = parseMarkdown(markdown);
	const flags = findFlagsInMdast(root, markdown).length;
	stripFlagsFromMdast(root);
	return { flags, shape: treeOf(root) };
}

export function flagPlaceAfter(
	markdown: string,
	range: { from: number; to: number },
): number | null {
	const visible = readVisibleText(markdown);
	const before = shapeWithoutFlags(markdown);
	const place = placesAfter(visible, lettersEnd(visible, range)).find(
		({ end }) => {
			const after = shapeWithoutFlags(
				markdown.slice(0, end) +
					flagInsertion(markdown, end) +
					markdown.slice(end),
			);
			return after.flags === before.flags + 1 && after.shape === before.shape;
		},
	);
	return place?.end ?? null;
}
