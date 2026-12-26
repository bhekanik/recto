import type { Nodes, Root } from "mdast";
import { visit } from "unist-util-visit";

import { readTree } from "./parse";
import { parsePassage, textOf } from "./visible-text";

type Range = { from: number; to: number };

const FREE = new Set(["root", "text", "emphasis", "strong", "delete", "break"]);

function detailOf(node: Nodes): string {
	if (node.type === "link" || node.type === "image") return node.url;
	if ("identifier" in node) return node.identifier;
	if (node.type === "inlineCode" || node.type === "html") return node.value;
	return "";
}

function markupIn(root: Root): string {
	const parts: string[] = [];
	visit(root, (node) => {
		if (!FREE.has(node.type)) parts.push(`${node.type} ${detailOf(node)}`);
	});
	return parts.sort().join("\n");
}

function footnotesIn(text: string): string {
	return (text.match(/\[\^[^\]\s]+\]/g) ?? []).sort().join(" ");
}

export function keepsMarkup(
	markdown: string,
	{ from, to }: Range,
	text: string,
): boolean {
	const block = readTree(markdown).children.find(
		({ position }) =>
			(position?.start.offset ?? from + 1) <= from &&
			(position?.end.offset ?? 0) >= to,
	)?.position;
	const start = block?.start.offset;
	const end = block?.end.offset;
	if (start === undefined || end === undefined) return false;
	const before = markdown.slice(start, end);
	const after = markdown.slice(start, from) + text + markdown.slice(to, end);
	return (
		footnotesIn(before) === footnotesIn(after) &&
		markupIn(parsePassage(before, markdown)) ===
			markupIn(parsePassage(after, markdown))
	);
}

function marksShownIn(markdown: string): number {
	return textOf(readTree(markdown)).match(/[*_~]/g)?.length ?? 0;
}

export function showsMoreMarks(before: string, after: string): boolean {
	return marksShownIn(after) > marksShownIn(before);
}
