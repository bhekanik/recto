import type { ListItem, Nodes, Root, RootContent } from "mdast";
import { visit } from "unist-util-visit";

import { parseMarkdown } from "./parse";

type Range = { from: number; to: number };

export type Replacement = Range & { text: string };

const TOKENS = /[\p{L}\p{N}'’-]+|\s+|[^\p{L}\p{N}'’\s-]+/gu;
const LEADING_MARKUP = /^[*_~`[\]]+/;
const TRAILING_MARKUP = /[*_~`[\]]+$/;

function trimmed(original: string, text: string, fromEnd: boolean) {
	const before = original.match(TOKENS) ?? [];
	const after = text.match(TOKENS) ?? [];
	const shared = Math.min(before.length, after.length);
	const headUpTo = (limit: number) => {
		let count = 0;
		while (count < limit && before[count] === after[count]) count++;
		return count;
	};
	const tailUpTo = (limit: number) => {
		let count = 0;
		while (count < limit && before.at(-1 - count) === after.at(-1 - count))
			count++;
		return count;
	};
	const first = fromEnd ? tailUpTo(shared) : headUpTo(shared);
	const second = fromEnd ? headUpTo(shared - first) : tailUpTo(shared - first);
	const [head, tail] = fromEnd ? [second, first] : [first, second];
	const from = before.slice(0, head).join("").length;
	const to =
		original.length - before.slice(before.length - tail).join("").length;
	const middle = original.slice(from, to);
	const leading = LEADING_MARKUP.exec(middle)?.[0].length ?? 0;
	const trailing = TRAILING_MARKUP.exec(middle.slice(leading))?.[0].length ?? 0;
	return {
		from: from + leading,
		to: to - trailing,
		text: after.slice(head, after.length - tail).join(""),
	};
}

export function narrowReplacements(
	original: string,
	text: string,
): Replacement[] {
	return [
		trimmed(original, text, false),
		trimmed(original, text, true),
		{ from: 0, to: original.length, text },
	];
}

const ONLY_LETTERS = /^\p{L}(?:[\p{L}'’ ]*\p{L})?$/u;
const NAMES_OR_ADDRESSES = /[[\]<&@/]|www\./i;
const LABELS = /\[((?:\\.|[^[\]\\])+)\]/g;
const DEFINED_LABEL = /^\[((?:\\.|[^[\]\\])+)\]:/;

function treeOf(node: Nodes): string {
	return JSON.stringify(node, (key, value) => {
		if (key === "position") return undefined;
		if (key !== "children") return value;
		return value.length === 0
			? "empty"
			: value.filter((child: Nodes) => child.type !== "text");
	});
}

function markupOf(root: Root, source: string): string {
	const markup: string[] = [];
	let end = 0;
	visit(root, "text", ({ position }) => {
		if (position?.start.offset === undefined) return;
		markup.push(source.slice(end, position.start.offset));
		end = position.end.offset ?? end;
	});
	return [...markup, source.slice(end)].join("").replace(/\s+/g, "");
}

function nameOf(label: string): string {
	return label.replace(/\s+/g, " ").trim().toLowerCase().toUpperCase();
}

function definitionsIn(root: Root, markdown: string): Map<string, string> {
	const definitions = new Map<string, string>();
	visit(root, ["definition", "footnoteDefinition"], ({ type, position }) => {
		const source = markdown.slice(position?.start.offset, position?.end.offset);
		const defined = DEFINED_LABEL.exec(source);
		const name = nameOf(defined?.[1] ?? "");
		if (!defined || definitions.has(name)) return;
		definitions.set(
			name,
			type === "definition" ? source : `${defined[0]} Note`,
		);
	});
	return definitions;
}

type Block = Range & { source: string; shape: string };

function covers({ position }: Nodes, { from, to }: Range): boolean {
	const start = position?.start.offset;
	const end = position?.end.offset;
	return start !== undefined && end !== undefined && start <= from && end >= to;
}

function blockReader(markdown: string) {
	const root = parseMarkdown(markdown);
	const definitions = definitionsIn(root, markdown);
	const blocks = new Map<Nodes, Block | null>();

	const withDefinitions = (source: string): string => {
		const used = new Set(
			[...source.matchAll(LABELS)].flatMap(
				([, label]) => definitions.get(nameOf(label ?? "")) ?? [],
			),
		);
		return [source, ...used].join("\n\n");
	};

	const shapeOf = (source: string, root: Root): string =>
		`${treeOf(root)}\n${markupOf(root, source)}`;

	const read = (node: RootContent | ListItem): Block | null => {
		const start = node.position?.start.offset ?? 0;
		const from = markdown.lastIndexOf("\n", start - 1) + 1;
		const to = node.position?.end.offset ?? from;
		const source = markdown.slice(from, to);
		const defined = withDefinitions(source);
		const alone = parseMarkdown(defined);
		const [first] = alone.children;
		const same =
			node.type === "listItem" && first?.type === "list"
				? first.children[0]
				: first;
		return same && treeOf(same) === treeOf(node)
			? { from, to, source, shape: shapeOf(defined, alone) }
			: null;
	};

	return {
		shapeAfter(source: string): string {
			const defined = withDefinitions(source);
			return shapeOf(defined, parseMarkdown(defined));
		},
		blockAt(range: Range): Block | null {
			const child = root.children.find((node) => covers(node, range));
			const node =
				child?.type === "list"
					? child.children.find((item) => covers(item, range))
					: child;
			if (!node) return null;
			const known = blocks.get(node);
			if (known !== undefined) return known;
			const block = read(node);
			blocks.set(node, block);
			return block;
		},
	};
}

export function safeReplacements(
	markdown: string,
): (wanted: Replacement) => Replacement | null {
	let reader: ReturnType<typeof blockReader> | undefined;
	const plainParagraphs = new Map<number, boolean>();

	const isInPlainParagraph = ({ from, to }: Range): boolean => {
		const start = markdown.lastIndexOf("\n\n", from) + 1;
		const known = plainParagraphs.get(start);
		if (known !== undefined) return known;
		const end = markdown.indexOf("\n\n", to);
		const isPlain = !NAMES_OR_ADDRESSES.test(
			markdown.slice(start, end === -1 ? undefined : end),
		);
		plainParagraphs.set(start, isPlain);
		return isPlain;
	};

	return (wanted) => {
		const original = markdown.slice(wanted.from, wanted.to);
		if (
			ONLY_LETTERS.test(original) &&
			ONLY_LETTERS.test(wanted.text) &&
			isInPlainParagraph(wanted)
		)
			return wanted;

		reader ??= blockReader(markdown);
		const { shapeAfter } = reader;
		const block = reader.blockAt(wanted);
		if (!block) return null;
		const narrowed = narrowReplacements(original, wanted.text).map(
			({ from, to, text }) => ({
				from: wanted.from + from,
				to: wanted.from + to,
				text,
			}),
		);
		return (
			[wanted, ...narrowed].find(
				({ from, to, text }) =>
					shapeAfter(
						block.source.slice(0, from - block.from) +
							text +
							block.source.slice(to - block.from),
					) === block.shape,
			) ?? null
		);
	};
}
