import type { Nodes, Root } from "mdast";
import { visit } from "unist-util-visit";

import { parseMarkdown } from "./parse";

export type Replacement = { from: number; to: number; text: string };

const TOKENS = /[\p{L}\p{N}'’-]+|\s+|[^\p{L}\p{N}'’\s-]+/gu;
const MARKUP = /[*_~`[\]<>\\]/;
const MARKUP_CHARACTERS = /[*_~`[\]<>\\]/g;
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

function countMarkup(text: string): number {
	return text.match(MARKUP_CHARACTERS)?.length ?? 0;
}

function describe(node: Nodes): string | null {
	switch (node.type) {
		case "link":
			return `link ${node.url} ${node.children.length > 0}`;
		case "linkReference":
			return `reference ${node.identifier} ${node.children.length > 0}`;
		case "image":
			return `image ${node.url} ${node.alt}`;
		case "imageReference":
		case "footnoteReference":
			return `${node.type} ${node.identifier}`;
		case "inlineCode":
		case "html":
			return `${node.type} ${node.value}`;
		default:
			return null;
	}
}

function inspect(markdown: string): { kept: string; stray: number } {
	const kept: string[] = [];
	let stray = 0;
	visit(parseMarkdown(markdown), (node) => {
		if (node.type === "text") stray += countMarkup(node.value);
		const description = describe(node);
		if (description) kept.push(description);
	});
	return { kept: kept.join("\n"), stray };
}

function definitionsIn(root: Root, markdown: string): string {
	const definitions: string[] = [];
	visit(root, "definition", ({ position }) => {
		definitions.push(
			markdown.slice(position?.start.offset, position?.end.offset),
		);
	});
	return definitions.map((definition) => `\n\n${definition}`).join("");
}

function mayBreakMarkup(markdown: string, { from, to, text }: Replacement) {
	if (MARKUP.test(markdown.slice(from, to))) return true;
	const opensAGap = text === "" || /^\s|\s$/.test(text);
	return (
		opensAGap && MARKUP.test(markdown.slice(Math.max(0, from - 1), to + 1))
	);
}

export function safeReplacements(
	markdown: string,
): (wanted: Replacement) => Replacement | null {
	let parsed: { root: Root; definitions: string } | undefined;

	return (wanted) => {
		if (!mayBreakMarkup(markdown, wanted)) return wanted;
		if (!parsed) {
			const root = parseMarkdown(markdown);
			parsed = { root, definitions: definitionsIn(root, markdown) };
		}
		const { root, definitions } = parsed;
		const block = root.children.find(
			({ position }) => (position?.end.offset ?? 0) >= wanted.to,
		)?.position;
		const start = block?.start.offset;
		const end = block?.end.offset;
		if (start === undefined || end === undefined || start > wanted.from)
			return null;

		const before = inspect(markdown.slice(start, end) + definitions);
		const isSafe = ({ from, to, text }: Replacement) => {
			const after = inspect(
				markdown.slice(start, from) +
					text +
					markdown.slice(to, end) +
					definitions,
			);
			return (
				after.kept === before.kept &&
				after.stray <= before.stray + countMarkup(text)
			);
		};
		return (
			narrowReplacements(markdown.slice(wanted.from, wanted.to), wanted.text)
				.map(({ from, to, text }) => ({
					from: wanted.from + from,
					to: wanted.from + to,
					text,
				}))
				.find(isSafe) ?? null
		);
	};
}
