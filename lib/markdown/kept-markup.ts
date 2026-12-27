import type { Nodes } from "mdast";
import { visit } from "unist-util-visit";

import { bodyOf } from "./frontmatter";
import { parseMarkdown, readTree } from "./parse";
import { textOf } from "./visible-text";

const LABEL = /\[([^[\]]+)\]/g;
const MARK = /\\[\s\S]|[\\`*_~[\]<>|]/g;
const LITERAL = /[*_~`[\]]/g;
const SOMETHING_TO_READ = /[\p{L}\p{N}\p{P}\p{S}]/u;
const BLANK_LINE = /\n[ \t\r]*\n/;
const MAY_MAKE_A_TARGET = /[[\]<>\\`~&@]|:\/\/|www/i;
const STARTS_AS_WORDS = /^[\p{L}"'“‘(]/u;
const IS_IN_ONE_BLOCK = /^[\p{L}"'“‘([!][^\r\n`~<>]*$/u;
const WHOLE = new Set<Nodes["type"]>([
	"image",
	"imageReference",
	"inlineCode",
	"footnoteReference",
	"html",
]);

/** `text` in the letters an `identifier` has, with no spaces or quote marks. */
export function labelled(text: string): string {
	return text
		.replaceAll("\0", "\uFFFD")
		.toLowerCase()
		.toUpperCase()
		.toLowerCase()
		.replace(/[\s>]+/g, "");
}

type Markup = { pieces: string[]; html: string[]; marks: Map<string, number> };

function labelsIn(draft: string): Set<string> {
	const labels = new Set<string>();
	visit(readTree(draft), (node) => {
		if (node.type === "definition") labels.add(node.identifier);
		if (node.type === "footnoteDefinition") labels.add(`^${node.identifier}`);
	});
	return labels;
}

function isEmptyLink(node: Nodes): boolean {
	const holds = (child: Nodes): boolean =>
		WHOLE.has(child.type) ||
		("children" in child && child.children.some(holds));
	return !SOMETHING_TO_READ.test(textOf(node)) && !holds(node);
}

function markupOf(
	passage: string,
	labels: ReadonlySet<string>,
	isAtStart: boolean,
): Markup {
	const used = new Set(
		[...passage.matchAll(LABEL)]
			.map(([, label = ""]) => label.toLowerCase().replace(/\s+/g, " ").trim())
			.filter((label) => labels.has(label)),
	);
	const source = (isAtStart ? "" : "x ") + passage.replace(/\n[ \t>]+/g, "\n");
	const definitions = [...used].map((label) => `[${label}]: x`);
	const root = parseMarkdown([source, ...definitions].join("\n\n"));
	const pieces: string[] = root.children
		.filter(({ position }) => (position?.start.offset ?? 0) < source.length)
		.map(({ type }) => type);
	const html: string[] = [];
	const marks = new Map<string, number>();
	const count = (text: string, pattern: RegExp, kind = "") => {
		for (const [mark] of text.matchAll(pattern))
			marks.set(kind + mark, (marks.get(kind + mark) ?? 0) + 1);
	};
	let rest = "";
	let at = 0;
	const skip = (from: number, to: number) => {
		rest += `${source.slice(at, from)} `;
		at = to;
	};
	const walk = (node: Nodes, outer: string) => {
		const from = node.position?.start.offset ?? 0;
		const to = node.position?.end.offset ?? 0;
		if (node.type !== "root" && from >= source.length) return;
		const written = source.slice(from, to).replace(/\s+/g, " ");
		if (WHOLE.has(node.type)) {
			(node.type === "html" ? html : pieces).push(outer + written);
			skip(from, to);
			return;
		}
		if (node.type === "text") count(node.value, LITERAL, "shown ");
		if (!("children" in node)) return;
		if (node.type !== "link" && node.type !== "linkReference") {
			for (const child of node.children) walk(child, outer);
			return;
		}
		const words = {
			from: node.children[0]?.position?.start.offset ?? to,
			to: node.children.at(-1)?.position?.end.offset ?? to,
		};
		if (!written.startsWith("[")) {
			pieces.push(outer + written);
			skip(from, to);
			return;
		}
		const target = "identifier" in node ? node.identifier : "";
		const end = source.slice(words.to, to).replace(/\s+/g, " ");
		const link = `${outer}${JSON.stringify([end, target, isEmptyLink(node)])} `;
		pieces.push(link);
		skip(from, words.from);
		for (const child of node.children) walk(child, link);
		skip(words.to, to);
	};
	walk(root, "");
	count(rest + source.slice(at), MARK);
	return { pieces: pieces.sort(), html, marks };
}

export function markupKeeper(
	draft: string,
	{ from, to }: { from: number; to: number },
	isAtStart: boolean,
): (text: string) => boolean {
	const labels = labelsIn(draft);
	const old = markupOf(draft.slice(from, to), labels, isAtStart);
	const isSame = (one: string[], other: string[]) =>
		one.length === other.length &&
		one.every((piece, index) => piece === other[index]);
	return (text) => {
		const now = markupOf(text, labels, isAtStart);
		return (
			isSame(old.pieces, now.pieces) &&
			isSame(old.html, now.html) &&
			[...now.marks].every(
				([mark, count]) => count <= (old.marks.get(mark) ?? 0),
			)
		);
	};
}

function targetsIn(markdown: string) {
	const root = bodyOf(readTree(markdown), markdown);
	const addresses = new Map<string, string>();
	visit(root, "definition", ({ identifier, url }) => {
		if (!addresses.has(identifier)) addresses.set(identifier, url);
	});
	const targets = new Map<string, number>();
	const count = (...target: (string | undefined)[]) => {
		const key = JSON.stringify(target);
		targets.set(key, (targets.get(key) ?? 0) + 1);
	};
	visit(root, (node) => {
		switch (node.type) {
			case "image":
			case "link":
				count(node.type, node.url);
				break;
			case "imageReference":
				count("image", addresses.get(node.identifier));
				break;
			case "linkReference":
				count("link", addresses.get(node.identifier));
				break;
			case "definition":
				count(node.type, node.identifier, node.url);
				break;
			case "footnoteDefinition":
				count(node.type, node.identifier);
				break;
			case "html":
				count(node.type, node.value);
				break;
		}
	});
	return { targets, addresses };
}

export function targetKeeper(
	passage: string,
	draft = passage,
): (changed: string) => boolean {
	const known = targetsIn(draft);
	const old = targetsIn(passage);
	return (changed) => {
		const now = targetsIn(changed);
		return (
			[...now.targets].every(([target, count]) =>
				target.startsWith('["link"')
					? known.targets.has(target)
					: count <= (old.targets.get(target) ?? 0),
			) &&
			[...now.addresses].every(
				([label, url]) => (known.addresses.get(label) ?? url) === url,
			)
		);
	};
}

export function harmlessWords(
	draft: string,
	{ from, to }: { from: number; to: number },
): (text: string) => boolean {
	const earlier = draft.slice(0, from);
	const before = earlier.split(BLANK_LINE).at(-1) ?? "";
	const [after = ""] = draft.slice(to).split(BLANK_LINE, 1);
	const isInHeader =
		/^\uFEFF?---/.test(draft) && !/\n---[ \t]*\r?\n/.test(earlier);
	const mayBeInHtml = /<(?:script|style|pre|textarea)\b|<!|<\?/i.test(earlier);
	const passage = draft.slice(from, to);
	const [, label = ""] = /^\[([^\]]+)\]/.exec(passage) ?? [];
	const mayHideDefinition =
		label !== "" && labelled(draft.slice(to)).includes(`[${labelled(label)}]:`);
	const isAlone =
		IS_IN_ONE_BLOCK.test(passage) &&
		!isInHeader &&
		!mayBeInHtml &&
		!mayHideDefinition;
	return (text) =>
		isAlone &&
		STARTS_AS_WORDS.test(text) &&
		!MAY_MAKE_A_TARGET.test(before + text + after);
}
