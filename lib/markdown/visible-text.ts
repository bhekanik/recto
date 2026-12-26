import type { Nodes } from "mdast";

import { parseMarkdown } from "./parse";

const NOT_LETTERS = /[^\p{L}\p{M}\p{N}]+/gu;
const LINK_DEFINITION = /^ {0,3}\[[^\]^\n][^\]\n]*\]:.*$/gm;
const HALF_OPEN_MARKUP =
	/\]\((?:[^()\n]|\([^()\n]*\))*\)|\]\[[^\]\n]*\]|\*+|~~|`|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu;

export function lettersOf(text: string): string {
	return text.replace(NOT_LETTERS, "");
}

export function textOf(node: Nodes): string {
	if (node.type === "text" || node.type === "inlineCode") return node.value;
	if (node.type === "break") return " ";
	if (!("children" in node)) return "";
	const inline = node.type !== "root" && node.type !== "list";
	return node.children.map(textOf).join(inline ? "" : " ");
}

export function visibleText(markdown: string, from: number, to: number) {
	const passage = markdown.slice(from, to);
	const definitions = passage.includes("[")
		? (markdown.match(LINK_DEFINITION) ?? [])
		: [];
	const root = parseMarkdown([passage, ...definitions].join("\n\n"));
	return textOf(root).replace(HALF_OPEN_MARKUP, "").trim();
}
