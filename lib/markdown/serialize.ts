import type { Nodes, Paragraph, Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkStringify, {
	type Options as StringifyOptions,
} from "remark-stringify";
import { unified } from "unified";

import { CANONICAL_STRINGIFY } from "./stringify-options";

type Handle = NonNullable<NonNullable<StringifyOptions["handlers"]>["root"]>;
type State = Parameters<Handle>[2];
type Info = Parameters<Handle>[3];
type Block = { line: number; column: number; lines: number };

export type WrittenBlocks = {
	markdown: string;
	placeOf: (block: Nodes) => { from: number; to: number } | null;
};

const LINE_END = /\n/g;
const BLOCK_PARENTS = new Set([
	"root",
	"list",
	"listItem",
	"blockquote",
	"footnoteDefinition",
]);

const INLINE = new Set([
	"break",
	"delete",
	"emphasis",
	"footnoteReference",
	"image",
	"imageReference",
	"inlineCode",
	"link",
	"linkReference",
	"strong",
	"text",
]);

let collectBlocks = false;
let blocks = new WeakMap<Nodes, Block>();
let activeTopStarts: number[] | null = null;
let lastTopStarts: { root: Root; starts: number[] } | null = null;
const writtenText = new WeakMap<Root, string>();
const writtenCache = new WeakMap<Root, WrittenBlocks>();

function noteBlocks(state: State): void {
	const { handle } = state;
	const note: typeof handle = (node: Nodes, parent, current, info) => {
		const output = handle(node, parent, current, info);
		if (!parent || !BLOCK_PARENTS.has(parent.type)) return output;
		const { line, column } = info.now;
		const lines = output.match(LINE_END)?.length ?? 0;
		blocks.set(node, { line, column, lines });
		if (node.type === "table")
			node.children.forEach((row, index) => {
				const place =
					index === 0
						? { line, column }
						: { line: line + index + 1, column: info.lineShift + 1 };
				blocks.set(row, { ...place, lines: 0 });
			});
		return output;
	};
	state.handle = Object.assign(note, handle);
}

function betweenRootChildren(
	left: Root["children"][number],
	right: Root["children"][number],
	parent: Root,
	state: State,
): string {
	let index = state.join.length;
	while (index--) {
		const result = state.join[index]?.(left, right, parent, state);
		if (result === true || result === 1) break;
		if (typeof result === "number") return "\n".repeat(1 + result);
		if (result === false) return "\n\n<!---->\n\n";
	}
	return "\n\n";
}

function writeRootFlow(root: Root, state: State, info: Info): string {
	const { children, indexStack } = {
		children: root.children,
		indexStack: state.indexStack,
	};
	const tracker = state.createTracker(info);
	const results: string[] = [];
	const starts: number[] = [];
	let offset = 0;
	indexStack.push(-1);
	for (let index = 0; index < children.length; index += 1) {
		const child = children[index];
		if (!child) continue;
		indexStack[indexStack.length - 1] = index;
		starts.push(offset);
		const chunk = tracker.move(
			state.handle(child, root, state, {
				before: "\n",
				after: "\n",
				...tracker.current(),
			}),
		);
		results.push(chunk);
		offset += chunk.length;
		if (child.type !== "list") {
			state.bulletLastUsed = undefined;
		}
		const next = children[index + 1];
		if (next) {
			const gap = tracker.move(betweenRootChildren(child, next, root, state));
			results.push(gap);
			offset += gap.length;
		}
	}
	indexStack.pop();
	activeTopStarts = starts;
	return results.join("");
}

const writeRoot: Handle = (root: Root, _, state, info) => {
	if (collectBlocks) {
		noteBlocks(state);
		if (!root.children.some(({ type }) => INLINE.has(type)))
			return state.containerFlow(root, info);
	} else if (!root.children.some(({ type }) => INLINE.has(type))) {
		return writeRootFlow(root, state, info);
	}
	activeTopStarts = null;
	const exit = state.enter("phrasing");
	const markdown = state.containerPhrasing(
		root as Parameters<typeof state.containerPhrasing>[0],
		info,
	);
	exit();
	return markdown;
};

const serializer = unified()
	.use(remarkStringify, {
		...CANONICAL_STRINGIFY,
		handlers: { root: writeRoot },
	})
	.use(remarkGfm)
	.use(remarkFrontmatter, ["yaml"]);

export function stringifyMdast(mdast: Root): string {
	activeTopStarts = null;
	const markdown = serializer.stringify(mdast);
	lastTopStarts = activeTopStarts
		? { root: mdast, starts: activeTopStarts }
		: null;
	writtenText.set(mdast, markdown);
	writtenCache.delete(mdast);
	return markdown;
}

export function topBlockStarts(mdast: Root): number[] | null {
	return lastTopStarts?.root === mdast ? lastTopStarts.starts : null;
}

const NEXT: Paragraph = {
	type: "paragraph",
	children: [{ type: "text", value: "x" }],
};

export function writeBeforeNext(blocks: Root["children"]): string {
	return stringifyMdast({ type: "root", children: [...blocks, NEXT] }).slice(
		0,
		-2,
	);
}

export function writeBeforeNextWithStarts(blocks: Root["children"]): {
	markdown: string;
	starts: number[] | null;
} {
	const root: Root = { type: "root", children: [...blocks, NEXT] };
	const markdown = stringifyMdast(root).slice(0, -2);
	const rawStarts = topBlockStarts(root);
	return {
		markdown,
		starts: rawStarts ? rawStarts.slice(0, blocks.length) : null,
	};
}

export function writtenBlocks(mdast: Root): WrittenBlocks | undefined {
	const cached = writtenCache.get(mdast);
	if (cached) return cached;
	const markdown = writtenText.get(mdast);
	if (markdown === undefined) return undefined;
	let known: WeakMap<Nodes, Block> | undefined;
	let lines: number[] | undefined;
	const entry: WrittenBlocks = {
		markdown,
		placeOf(block) {
			if (!known) {
				blocks = new WeakMap();
				collectBlocks = true;
				try {
					serializer.stringify(mdast);
				} finally {
					collectBlocks = false;
				}
				known = blocks;
			}
			const place = known.get(block);
			if (!place) return null;
			lines ??= [
				0,
				...Array.from(markdown.matchAll(LINE_END), ({ index }) => index + 1),
			];
			const next = lines[place.line + place.lines];
			let from = (lines[place.line - 1] ?? 0) + place.column - 1;
			while (markdown[from] === " ") from += 1;
			return {
				from,
				to: next === undefined ? markdown.length : next - 1,
			};
		},
	};
	writtenCache.set(mdast, entry);
	return entry;
}
