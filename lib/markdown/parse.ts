import type { Nodes, Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import {
	blockStarts,
	changedPassages,
	differsSharply,
	NEXT_BLOCK,
} from "./changed-passage";
import { hasOpenHeader } from "./header";

type Tree = { markdown: string; root: Root; starts?: readonly number[] };
type Shift = { lines: number; offset: number };

const bodyParser = unified().use(remarkParse).use(remarkGfm).freeze();
const parser = bodyParser().use(remarkFrontmatter, ["yaml"]);

export function parseWithoutHeader(markdown: string): Root {
	return bodyParser.parse(markdown);
}

/** Parse canonical Markdown into remark MDAST. */
export function parseMarkdown(markdown: string): Root {
	return hasOpenHeader(markdown.replace(/^\uFEFF/, ""))
		? parseWithoutHeader(markdown)
		: parser.parse(markdown);
}

function shifted<T extends Nodes>(node: T, by: Shift): T {
	if (by.lines === 0 && by.offset === 0) return node;
	const moved = { ...node };
	if (node.position) {
		const { start, end } = node.position;
		const move = ({ line, column, offset }: typeof start) => ({
			line: line + by.lines,
			column,
			offset: (offset ?? 0) + by.offset,
		});
		moved.position = { start: move(start), end: move(end) };
	}
	if ("children" in moved)
		moved.children = moved.children.map((child) =>
			shifted(child as Nodes, by),
		) as typeof moved.children;
	return moved;
}

function lineOf(node: Nodes | undefined): number {
	return node?.position?.start.line ?? 1;
}

function readChange(known: Tree, markdown: string): Root | null {
	if (differsSharply(known.markdown.length, markdown.length)) return null;
	const { children, position } = known.root;
	known.starts ??= blockStarts(known.root);
	const text = { markdown: known.markdown, starts: known.starts };
	for (const { from, to, before, after, isLast } of changedPassages(
		text,
		markdown,
	)) {
		if (from === 0 && isLast) return null;
		const source = markdown.slice(from, to);
		const read = parseMarkdown(isLast ? source : source + NEXT_BLOCK);
		const next = isLast ? undefined : read.children.pop();
		if (!isLast && next?.position?.start.offset !== source.length) continue;
		const inPlace = {
			lines: from === 0 ? 0 : lineOf(children[before]) - 1,
			offset: from,
		};
		const below = {
			lines: lineOf(next) + inPlace.lines - lineOf(children[after]),
			offset: markdown.length - known.markdown.length,
		};
		const end = isLast
			? shifted(read, inPlace).position?.end
			: shifted({ type: "root", children: [], position }, below).position?.end;
		const blocks = [
			...children.slice(0, before),
			...read.children.map((node) => shifted(node, inPlace)),
			...children.slice(after).map((node) => shifted(node, below)),
		];
		if (!end) return null;
		return {
			type: "root",
			children: blocks,
			position: { start: { line: 1, column: 1, offset: 0 }, end },
		};
	}
	return null;
}

function changedSpan(a: string, b: string): number {
	const min = Math.min(a.length, b.length);
	let start = 0;
	while (start < min && a.charCodeAt(start) === b.charCodeAt(start)) start += 1;
	const remaining = min - start;
	let end = 0;
	while (
		end < remaining &&
		a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)
	) {
		end += 1;
	}
	return Math.max(a.length, b.length) - start - end;
}

let latest: Tree[] = [];

export function knownTree(markdown: string): Readonly<Root> | undefined {
	return latest.find((tree) => tree.markdown === markdown)?.root;
}

export function readTree(markdown: string): Readonly<Root> {
	let root = knownTree(markdown);
	if (!root && latest.length > 0) {
		const ordered =
			latest.length === 1
				? latest
				: [...latest].sort(
						(a, b) =>
							changedSpan(a.markdown, markdown) -
							changedSpan(b.markdown, markdown),
					);
		for (const tree of ordered) {
			const changed = readChange(tree, markdown);
			if (changed) {
				root = changed;
				break;
			}
		}
	}
	root ??= parseMarkdown(markdown);
	const others = latest.filter((tree) => tree.markdown !== markdown);
	latest = [{ markdown, root }, ...others].slice(0, 5);
	return root;
}

/** Runs `work`, whose own small texts do not take the place of the kept trees. */
export function asideFromTrees<T>(work: () => T): T {
	const kept = latest;
	try {
		return work();
	} finally {
		latest = kept;
	}
}
