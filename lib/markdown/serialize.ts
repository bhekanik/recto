import type { Nodes, Paragraph, Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkStringify, {
	type Options as StringifyOptions,
} from "remark-stringify";
import { unified } from "unified";

import { CANONICAL_STRINGIFY } from "./stringify-options";

type Handle = NonNullable<NonNullable<StringifyOptions["handlers"]>["root"]>;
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

let blocks = new WeakMap<Nodes, Block>();
const written = new WeakMap<Root, WrittenBlocks>();

function noteBlocks(state: Parameters<Handle>[2]): void {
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

const writeRoot: Handle = (root: Root, _, state, info) => {
	noteBlocks(state);
	if (!root.children.some(({ type }) => INLINE.has(type)))
		return state.containerFlow(root, info);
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

/** Serialize remark MDAST to canonical Markdown bytes. */
export function stringifyMdast(mdast: Root): string {
	blocks = new WeakMap();
	const markdown = serializer.stringify(mdast);
	const known = blocks;
	let lines: number[] | undefined;
	written.set(mdast, {
		markdown,
		placeOf(block) {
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
	});
	return markdown;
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

export function writtenBlocks(mdast: Root): WrittenBlocks | undefined {
	return written.get(mdast);
}
