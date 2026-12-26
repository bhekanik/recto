import type { Nodes } from "mdast";

import { findFlags, flagInsertion } from "./flags";
import { bodyOf } from "./frontmatter";
import { readTree } from "./parse";
import { lettersOf, textOf } from "./visible-text";

type Range = { from: number; to: number };
type TextBlock = Range & { node: Nodes };

const TEXT_BLOCKS = new Set(["paragraph", "heading", "tableCell", "code"]);

function textBlocksOf(markdown: string): TextBlock[] {
	const blocks: TextBlock[] = [];
	const walk = (node: Nodes) => {
		if (TEXT_BLOCKS.has(node.type)) {
			const from = node.position?.start.offset;
			const to = node.position?.end.offset;
			if (from !== undefined && to !== undefined)
				blocks.push({ node, from, to });
		} else if ("children" in node) node.children.forEach(walk);
	};
	walk(bodyOf(readTree(markdown), markdown));
	return blocks;
}

function lastBlockIn(
	blocks: readonly TextBlock[],
	{ from, to }: Range,
): TextBlock | undefined {
	return blocks.findLast((block) => block.from < to && block.to > from);
}

export function textBlockAt(markdown: string, range: Range): Range | undefined {
	return lastBlockIn(textBlocksOf(markdown), range);
}

export function wordsAt(markdown: string, range: Range): Range | undefined {
	const node = lastBlockIn(textBlocksOf(markdown), range)?.node;
	if (!node || !("children" in node)) return undefined;
	const from = node.children[0]?.position?.start.offset;
	const to = node.children.at(-1)?.position?.end.offset;
	return from === undefined || to === undefined ? undefined : { from, to };
}

export function isInFootnote(markdown: string, { from, to }: Range): boolean {
	const holds = (node: Nodes): boolean => {
		const start = node.position?.start.offset ?? 0;
		const end = node.position?.end.offset ?? markdown.length;
		if (start >= to || end <= from) return false;
		return (
			node.type === "footnoteDefinition" ||
			("children" in node && node.children.some(holds))
		);
	};
	return holds(readTree(markdown));
}

export function lettersOfBlockAt(
	markdown: string,
	range: Range,
): { letters: string; sameBefore: number } | null {
	const blocks = textBlocksOf(markdown);
	const block = lastBlockIn(blocks, range);
	const letters = block ? lettersOf(textOf(block.node)) : "";
	if (!block || !letters) return null;
	const sameBefore = blocks.filter(
		({ node, from }) =>
			from < block.from && lettersOf(textOf(node)) === letters,
	).length;
	return { letters, sameBefore };
}

export function flagPlaceIn(
	shown: string,
	markdown: string,
	range: Range,
	note: string,
): number | null {
	const wanted = lettersOfBlockAt(markdown, range);
	if (!wanted) return null;
	const node = textBlocksOf(shown).filter(
		(block) => lettersOf(textOf(block.node)) === wanted.letters,
	)[wanted.sameBefore]?.node;
	const at =
		node && "children" in node
			? node.children.at(-1)?.position?.end.offset
			: undefined;
	if (at === undefined) return null;
	const flags = findFlags(shown).length;
	const flagged =
		shown.slice(0, at) + flagInsertion(shown, at, note) + shown.slice(at);
	return findFlags(flagged).length === flags + 1 ? at : null;
}
