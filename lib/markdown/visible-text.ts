import type { Nodes } from "mdast";

import { bodyOf, parseBody } from "./frontmatter";
import { readTree } from "./parse";

const NOT_LETTERS = /[^\p{L}\p{M}\p{N}]+/gu;
const LINK_DEFINITION = /^ {0,3}\[[^\]^\n][^\]\n]*\]:.*$/gm;
const HALF_OPEN_MARKUP =
	/\]\((?:[^()\n]|\([^()\n]*\))*\)|\]\[[^\]\n]*\]|\*+|~~|`|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu;

export const TEXT_BLOCKS = new Set([
	"paragraph",
	"heading",
	"tableCell",
	"code",
]);
const CODE = new Set<Nodes["type"]>(["code", "inlineCode"]);
const TEXT_TOKEN = /\\[!-/:-@[-`{-~]|&(?:#x?[\da-f]+|[a-z][a-z\d]*);|[\s\S]/giu;
const CODE_TOKEN = /\r\n|[\s\S]/gu;
const AMPERSAND = /^&(?:amp|#38|#x26);$/i;

type Place = { from: number; to: number };

type Shown = Place & { text: string };

export type MarkedShown = Shown & { marks: string };

export type VisibleText = { text: string; places: Place[]; marks: string[] };

export type VisibleOffsets = {
	text: string;
	froms: Int32Array;
	tos: Int32Array;
	length: number;
};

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

export function fenceLength(code: string): number {
	return /^(?:```|~~~).*\n?/.exec(code)?.[0].length ?? 0;
}

export function codeFence(source: string): number {
	const fence = /^`*/.exec(source)?.[0].length ?? 0;
	const inner = source.slice(fence, source.length - fence);
	const isPadded = /^[ \r\n][\s\S]*[ \r\n]$/.test(inner) && inner.trim();
	return isPadded ? fence + 1 : fence;
}

export function isBareLink(node: Nodes, source: string): boolean {
	return node.type === "link" && !source.startsWith("[");
}

export function unitsOf(
	{ type, value }: Extract<Nodes, { value: string }>,
	source: string,
	isInBareLink = false,
): Shown[] {
	const units: Shown[] = [];
	const add = (text: string, from: number, to: number) => {
		for (const unit of text.split("")) units.push({ text: unit, from, to });
	};
	const isLiteral = isInBareLink || CODE.has(type);
	const fence = type === "code" ? fenceLength(source) : 0;
	const start = type === "inlineCode" ? codeFence(source) : fence;
	const tokens = source
		.slice(start)
		.matchAll(isLiteral ? CODE_TOKEN : TEXT_TOKEN);
	let slash: number | null = null;
	for (const { index, 0: token } of tokens) {
		const at = units.length;
		if (at >= value.length) break;
		const from = start + index;
		const to = from + token.length;
		const next = String.fromCodePoint(value.codePointAt(at) ?? 0);
		const isSame = value.startsWith(token, at) && !AMPERSAND.test(token);
		if (!isLiteral && token.length === 2 && token[0] === "\\") {
			if (next === token[1]) add(next, from, to);
		} else if (type === "inlineCode" && /[\r\n]/.test(token)) {
			if (next === " ") add(next, from, to);
		} else if (isSame) {
			let end = slash ?? from;
			for (const char of token) {
				add(char, end, from + units.length - at + char.length);
				end = from + units.length - at;
			}
		} else if (!isLiteral && token.length > 2) add(next, from, to);
		slash = token === "\\" && units.length === at ? from : null;
	}
	return units;
}

export function parsePassage(passage: string, markdown: string) {
	const definitions = passage.includes("[")
		? (markdown.match(LINK_DEFINITION) ?? [])
		: [];
	return parseBody([passage, ...definitions].join("\n\n"));
}

function markOf(node: Nodes): string {
	if (node.type === "link") return `<link ${node.url}>`;
	if (node.type === "linkReference") return `<link [${node.identifier}]>`;
	if (CODE.has(node.type)) return "<code>";
	return ["emphasis", "strong", "delete"].includes(node.type)
		? `<${node.type}>`
		: "";
}

export function readVisible(
	passage: string,
	markdown: string,
	root: Nodes = parsePassage(passage, markdown),
): VisibleText {
	const places: Place[] = [];
	const marks: string[] = [];
	const chunks: string[] = [];
	const add = (shown: string, from: number, to: number, mark: string) => {
		if (from >= passage.length) return;
		chunks.push(shown);
		places.push({ from, to });
		marks.push(mark);
	};
	const walk = (node: Nodes, outer: string, isInBareLink: boolean) => {
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		const mark = outer + markOf(node);
		const source = "value" in node ? passage.slice(start, end) : "";
		if (start !== undefined && end !== undefined) {
			if (node.type === "text" && source === node.value) {
				if (source.length > 0) {
					chunks.push(source);
					for (let i = 0; i < source.length; ) {
						const code = source.charCodeAt(i);
						const step =
							code >= 0xd800 &&
							code <= 0xdbff &&
							i + 1 < source.length &&
							source.charCodeAt(i + 1) >= 0xdc00 &&
							source.charCodeAt(i + 1) <= 0xdfff
								? 2
								: 1;
						const from = start + i;
						const to = from + step;
						for (let k = 0; k < step; k += 1) {
							places.push({ from, to });
							marks.push(mark);
						}
						i += step;
					}
				}
			} else if (
				node.type === "text" ||
				node.type === "inlineCode" ||
				node.type === "code"
			) {
				for (const unit of unitsOf(node, source, isInBareLink))
					add(unit.text, start + unit.from, start + unit.to, mark);
			}
			if (node.type === "break") add(" ", start, end, mark);
		}
		if ("children" in node) {
			const isBare = isBareLink(node, passage.slice(start, (start ?? 0) + 1));
			for (const child of node.children) walk(child, mark, isBare);
		}
		if (end !== undefined && TEXT_BLOCKS.has(node.type))
			add(" ", end, end + 1, mark);
	};
	walk(root, "", false);
	return { text: chunks.join(""), places, marks };
}

export function readVisibleOffsets(
	passage: string,
	markdown: string,
	root: Nodes = parsePassage(passage, markdown),
): VisibleOffsets {
	let capacity = Math.max(256, passage.length + 64);
	let froms = new Int32Array(capacity);
	let tos = new Int32Array(capacity);
	let length = 0;
	const chunks: string[] = [];

	const ensure = (extra: number) => {
		const needed = length + extra;
		if (needed <= capacity) return;
		while (capacity < needed) capacity *= 2;
		const nextFroms = new Int32Array(capacity);
		const nextTos = new Int32Array(capacity);
		nextFroms.set(froms.subarray(0, length));
		nextTos.set(tos.subarray(0, length));
		froms = nextFroms;
		tos = nextTos;
	};

	const add = (shown: string, from: number, to: number) => {
		if (from >= passage.length) return;
		chunks.push(shown);
		ensure(1);
		froms[length] = from;
		tos[length] = to;
		length += 1;
	};

	const walk = (node: Nodes, isInBareLink: boolean) => {
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		const source = "value" in node ? passage.slice(start, end) : "";
		if (start !== undefined && end !== undefined) {
			if (node.type === "text" && source === node.value) {
				if (source.length > 0) {
					chunks.push(source);
					ensure(source.length);
					for (let i = 0; i < source.length; ) {
						const code = source.charCodeAt(i);
						if (
							code >= 0xd800 &&
							code <= 0xdbff &&
							i + 1 < source.length &&
							source.charCodeAt(i + 1) >= 0xdc00 &&
							source.charCodeAt(i + 1) <= 0xdfff
						) {
							const from = start + i;
							const to = from + 2;
							froms[length] = from;
							tos[length] = to;
							length += 1;
							froms[length] = from;
							tos[length] = to;
							length += 1;
							i += 2;
						} else {
							const from = start + i;
							froms[length] = from;
							tos[length] = from + 1;
							length += 1;
							i += 1;
						}
					}
				}
			} else if (
				node.type === "text" ||
				node.type === "inlineCode" ||
				node.type === "code"
			) {
				for (const unit of unitsOf(node, source, isInBareLink))
					add(unit.text, start + unit.from, start + unit.to);
			}
			if (node.type === "break") add(" ", start, end);
		}
		if ("children" in node) {
			const isBare = isBareLink(node, passage.slice(start, (start ?? 0) + 1));
			for (const child of node.children) walk(child, isBare);
		}
		if (end !== undefined && TEXT_BLOCKS.has(node.type)) add(" ", end, end + 1);
	};

	walk(root, false);
	return {
		text: chunks.join(""),
		froms: froms.subarray(0, length),
		tos: tos.subarray(0, length),
		length,
	};
}

export function visibleText(markdown: string, from: number, to: number) {
	const root = parsePassage(markdown.slice(from, to), markdown);
	return textOf(root).replace(HALF_OPEN_MARKUP, "").trim();
}

export function charactersIn(
	passage: string,
	markdown: string,
	root?: Nodes,
): MarkedShown[] {
	const { text, places, marks } = readVisible(passage, markdown, root);
	return places
		.map((place, index) => ({
			...place,
			text: text[index] ?? "",
			marks: marks[index] ?? "",
		}))
		.filter(({ text }) => text.trim());
}

export function charactersShown(markdown: string): Shown[] {
	const body = bodyOf(readTree(markdown), markdown);
	return charactersIn(markdown, markdown, body);
}
