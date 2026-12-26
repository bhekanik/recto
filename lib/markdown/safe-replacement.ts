import type { Nodes, Root } from "mdast";
import { visit } from "unist-util-visit";

import { parseMarkdown } from "./parse";

type Range = { from: number; to: number };

export type Replacement = Range & { text: string };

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
		case "definition":
			return `definition ${node.identifier} ${node.url}`;
		case "imageReference":
		case "footnoteReference":
		case "footnoteDefinition":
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

type References = { definitions: string; labels: Range[] };

const NO_REFERENCES: References = { definitions: "", labels: [] };

function referencesIn(root: Root, markdown: string): References {
	const definitions: string[] = [];
	const labels: Range[] = [];
	visit(root, (node) => {
		const from = node.position?.start.offset;
		const to = node.position?.end.offset;
		if (from === undefined || to === undefined) return;
		switch (node.type) {
			case "definition":
				definitions.push(markdown.slice(from, to));
				labels.push({ from, to });
				break;
			case "footnoteDefinition":
				definitions.push(`[^${node.label ?? node.identifier}]: Note`);
				labels.push({
					from,
					to: node.children[0]?.position?.start.offset ?? to,
				});
				break;
			case "linkReference":
			case "imageReference":
			case "footnoteReference":
				labels.push({ from, to });
				break;
		}
	});
	return {
		definitions: definitions.map((one) => `\n\n${one}`).join(""),
		labels,
	};
}

function mayBreakMarkup(
	markdown: string,
	{ from, to, text }: Replacement,
	labels: readonly Range[],
) {
	if (MARKUP.test(markdown.slice(from, to))) return true;
	if (labels.some((label) => from < label.to && label.from < to)) return true;
	const opensAGap = text === "" || /^\s|\s$/.test(text);
	return (
		opensAGap && MARKUP.test(markdown.slice(Math.max(0, from - 1), to + 1))
	);
}

export function safeReplacements(
	markdown: string,
): (wanted: Replacement) => Replacement | null {
	const hasDefinitions = markdown.includes("]:");
	let root = hasDefinitions ? parseMarkdown(markdown) : undefined;
	const { definitions, labels } = root
		? referencesIn(root, markdown)
		: NO_REFERENCES;

	return (wanted) => {
		if (!mayBreakMarkup(markdown, wanted, labels)) return wanted;
		root ??= parseMarkdown(markdown);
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
