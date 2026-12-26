import type { Nodes } from "mdast";

import { parseMarkdown } from "./parse";

const NOT_LETTERS = /[^\p{L}\p{M}\p{N}]+/gu;
const LINK_DEFINITION = /^ {0,3}\[[^\]^\n][^\]\n]*\]:.*$/gm;
const HALF_OPEN_MARKUP =
	/\]\((?:[^()\n]|\([^()\n]*\))*\)|\]\[[^\]\n]*\]|\*+|~~|`|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu;

const TEXT_BLOCKS = new Set(["paragraph", "heading", "tableCell", "code"]);
const SOURCE_TOKEN = /&(?:#x?[\da-f]+|[a-z][a-z\d]*);|[\s\S]/giu;

type Place = { from: number; to: number };

export type VisibleText = { text: string; places: Place[] };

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

export function parsePassage(passage: string, markdown: string) {
	const definitions = passage.includes("[")
		? (markdown.match(LINK_DEFINITION) ?? [])
		: [];
	return parseMarkdown([passage, ...definitions].join("\n\n"));
}

export function readVisible(passage: string, markdown: string): VisibleText {
	const places: Place[] = [];
	let text = "";
	const add = (shown: string, from: number, to: number) => {
		if (from >= passage.length) return;
		text += shown;
		for (let unit = 0; unit < shown.length; unit++) places.push({ from, to });
	};
	const align = (value: string, start: number, end: number) => {
		let at = 0;
		const source = passage.slice(start, end);
		for (const { index, 0: token } of source.matchAll(SOURCE_TOKEN)) {
			if (at >= value.length) return;
			const from = start + index;
			if (value.startsWith(token, at)) {
				let offset = 0;
				for (const char of token) {
					add(char, from + offset, from + offset + char.length);
					offset += char.length;
				}
				at += token.length;
			} else if (token.length > 2) {
				const char = String.fromCodePoint(value.codePointAt(at) ?? 0);
				add(char, from, from + token.length);
				at += char.length;
			}
		}
	};
	const walk = (node: Nodes) => {
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		if (start !== undefined && end !== undefined) {
			if (
				node.type === "text" ||
				node.type === "inlineCode" ||
				node.type === "code"
			)
				align(node.value, start, end);
			if (node.type === "break") add(" ", start, end);
		}
		if ("children" in node) node.children.forEach(walk);
		if (end !== undefined && TEXT_BLOCKS.has(node.type)) add(" ", end, end + 1);
	};
	walk(parsePassage(passage, markdown));
	return { text, places };
}

export function visibleText(markdown: string, from: number, to: number) {
	const root = parsePassage(markdown.slice(from, to), markdown);
	return textOf(root).replace(HALF_OPEN_MARKUP, "").trim();
}
