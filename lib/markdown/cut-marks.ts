import type { Nodes, Root } from "mdast";

import { bodyOf } from "./frontmatter";
import { parseMarkdown, readTree } from "./parse";
import { codeFence, TEXT_BLOCKS } from "./visible-text";

export type Range = { from: number; to: number };
export type Edit = Range & { insert: string };
type Side = "before" | "after";
export type Edge = { edits: Edit[]; closed: number; spaces: string };
type Delimiters = { open: string; close: string };
export type Mark = Range & {
	key: string;
	isCode: boolean;
	content: Range;
	around: (content: string) => Delimiters;
};

const ENDS_IN_SPACE = /[ \t]*(?:\\?\r?\n[ \t>]*)*$/;
const LATER_LINE_START = /\n[ \t>]*$/;
const QUOTED_LINE = /\n[ \t]*>/;
const STARTS_WITH_SPACE = /^(?:[ \t]|\\?\r?\n[ \t>]*)*/;

export function rangeOf(node: Nodes): Range {
	return {
		from: node.position?.start.offset ?? 0,
		to: node.position?.end.offset ?? 0,
	};
}

export function bodyIn(markdown: string): Readonly<Root> {
	return bodyOf(parseMarkdown(markdown), markdown);
}

function nodesAround(root: Readonly<Root>, offset: number): Nodes[] {
	const nodes: Nodes[] = [];
	let node: Nodes | undefined = root;
	while (node && "children" in node) {
		const children: Nodes[] = node.children;
		node = children.find((child) => {
			const { from, to } = rangeOf(child);
			return from < offset && offset < to;
		});
		if (node) nodes.push(node);
	}
	return nodes;
}

function aroundCode(written: Delimiters, content: string): Delimiters {
	const runs = new Set<string>(content.match(/`+/g));
	const needsPad = /^`|`$|^ [\s\S]*[^ ][\s\S]* $/.test(content);
	const isPadded = /[^`]$/.test(written.open);
	if (!runs.has(written.open.trim()) && (isPadded || !needsPad)) return written;
	let fence = "`";
	while (runs.has(fence)) fence += "`";
	const pad = needsPad ? " " : "";
	return { open: fence + pad, close: pad + fence };
}

function markOf(node: Nodes, markdown: string): Mark | null {
	const { from, to } = rangeOf(node);
	const markFor = (content: Range, target = "") => {
		const open = markdown.slice(from, content.from);
		const close = markdown.slice(content.to, to);
		const key = `${node.type} ${target}`;
		const isCode = node.type === "inlineCode";
		return { from, to, key, isCode, content, around: () => ({ open, close }) };
	};
	if (node.type === "inlineCode") {
		const fence = codeFence(markdown.slice(from, to));
		const mark = markFor({ from: from + fence, to: to - fence });
		return {
			...mark,
			around: (content) => aroundCode(mark.around(), content),
		};
	}
	if (
		node.type !== "emphasis" &&
		node.type !== "strong" &&
		node.type !== "delete" &&
		node.type !== "link" &&
		node.type !== "linkReference"
	)
		return null;
	const [first, last] = [node.children[0], node.children.at(-1)];
	if (!first || !last) return null;
	const content = { from: rangeOf(first).from, to: rangeOf(last).to };
	if (node.type === "link") {
		const mark = markFor(content, `${node.url} ${node.title ?? ""}`);
		if (markdown[from] === "[") return mark;
		const close = `](<${node.url}>)`;
		return { ...mark, around: () => ({ open: "[", close }) };
	}
	if (node.type === "linkReference") {
		const mark = markFor(content, node.identifier);
		if (node.referenceType === "full") return mark;
		const close = `][${node.label ?? node.identifier}]`;
		return { ...mark, around: () => ({ open: "[", close }) };
	}
	return markFor(content);
}

function marksOf(nodes: readonly Nodes[], markdown: string): Mark[] {
	return nodes.flatMap((node) => markOf(node, markdown) ?? []);
}

export function halfMarksFinder(markdown: string): (range: Range) => Range[] {
	const marks: Mark[] = [];
	const walk = (node: Nodes) => {
		marks.push(...marksOf([node], markdown));
		if ("children" in node) node.children.forEach(walk);
	};
	walk(bodyOf(readTree(markdown), markdown));
	return ({ from, to }) =>
		marks
			.filter((mark) => mark.from < from || to < mark.to)
			.flatMap((mark) => [
				{ from: mark.from, to: mark.content.from },
				{ from: mark.content.to, to: mark.to },
			])
			.filter((half) => half.from < to && from < half.to);
}

/**
 * `range` without the marks that hold all of it and no other text. A link that
 * is written as its own target stays: other words would lose the target.
 */
export function insideMarks(markdown: string, range: Range): Range {
	let inside = range;
	const walk = (node: Nodes) => {
		const { from, to } = rangeOf(node);
		if (inside.from < from || to < inside.to) return;
		const mark = markOf(node, markdown);
		if (
			mark &&
			inside.from <= mark.content.from &&
			mark.content.to <= inside.to
		) {
			const { open, close } = mark.around("x");
			const isWritten = markdown.slice(from, to).startsWith(open);
			if (!isWritten || !markdown.slice(from, to).endsWith(close)) return;
			inside = mark.content;
		}
		if ("children" in node) node.children.forEach(walk);
	};
	walk(bodyOf(readTree(markdown), markdown));
	return inside;
}

/**
 * `range` without the mark of its block, such as `#`, `-` or `>`. Null when it
 * is not in one block of text, or when more of its lines have such a mark.
 */
export function insideBlock(markdown: string, range: Range): Range | null {
	const blocks: Nodes[] = [];
	const walk = (node: Nodes) => {
		const { from, to } = rangeOf(node);
		if (to <= range.from || range.to <= from) return;
		if (TEXT_BLOCKS.has(node.type) || !("children" in node)) blocks.push(node);
		else node.children.forEach(walk);
	};
	walk(bodyOf(readTree(markdown), markdown));
	const [block, other] = blocks;
	if (!block || other) return null;
	if (!("children" in block)) {
		const { from, to } = rangeOf(block);
		return from < range.from && range.to < to ? range : null;
	}
	const [first, last] = [block.children[0], block.children.at(-1)];
	if (!first || !last) return null;
	const start = Math.max(range.from, rangeOf(first).from);
	const isLaterLine = LATER_LINE_START.test(markdown.slice(0, start));
	const line = markdown.slice(start).replace(isLaterLine ? /^[ \t>]+/ : "", "");
	const from = markdown.length - line.length;
	const to = Math.min(range.to, rangeOf(last).to);
	const isQuoted = QUOTED_LINE.test(markdown.slice(from, to));
	return from < to && !isQuoted ? { from, to } : null;
}

export function withStars(mark: Mark, markdown: string): Mark {
	if (markdown[mark.from] !== "_") return mark;
	const { open, close } = mark.around("");
	const stars = {
		open: open.replaceAll("_", "*"),
		close: close.replaceAll("_", "*"),
	};
	return { ...mark, around: () => stars };
}

function trimmed(markdown: string, { from, to, insert }: Edit): Edit[] {
	let [start, end, text] = [from, to, insert];
	while (start < end && text && markdown[end - 1] === text.at(-1)) {
		end--;
		text = text.slice(0, -1);
	}
	while (start < end && text && markdown[start] === text[0]) {
		start++;
		text = text.slice(1);
	}
	return start < end || text ? [{ from: start, to: end, insert: text }] : [];
}

export function cutBefore(
	markdown: string,
	marks: readonly Mark[],
	offset: number,
): Edge {
	const opens: Edit[] = [];
	let end = offset;
	let closes = "";
	let spaces = "";
	for (const { from, content, around } of marks.toReversed()) {
		if (!opens.length) {
			const kept = markdown.slice(content.from, Math.min(end, content.to));
			const words = kept.replace(ENDS_IN_SPACE, "");
			spaces = kept.slice(words.length) + spaces;
			end = words ? content.from + words.length : from;
			if (!words) continue;
		}
		const { open, close } = around(markdown.slice(content.from, end));
		opens.unshift({ from, to: content.from, insert: open });
		closes += close;
	}
	const edge = { from: end, to: offset, insert: closes + spaces };
	const edits = [...opens, edge].flatMap((edit) => trimmed(markdown, edit));
	return { edits, closed: opens.length, spaces };
}

export function cutAfter(
	markdown: string,
	marks: readonly Mark[],
	offset: number,
): Edge {
	const closes: Edit[] = [];
	let start = offset;
	let opens = "";
	let spaces = "";
	for (const { to, content, around } of marks.toReversed()) {
		if (!closes.length) {
			const kept = markdown.slice(Math.max(start, content.from), content.to);
			const words = kept.replace(STARTS_WITH_SPACE, "");
			spaces += kept.slice(0, kept.length - words.length);
			start = words ? content.to - words.length : to;
			if (!words) continue;
		}
		const { open, close } = around(markdown.slice(start, content.to));
		closes.push({ from: content.to, to, insert: close });
		opens = open + opens;
	}
	const edge = { from: offset, to: start, insert: spaces + opens };
	const edits = [edge, ...closes].flatMap((edit) => trimmed(markdown, edit));
	return { edits, closed: closes.length, spaces };
}

export function applied(markdown: string, edits: readonly Edit[]): string {
	return edits.reduce(
		(text, { from, to, insert }) =>
			text.slice(0, from) + insert + text.slice(to),
		markdown,
	);
}

export function follow(range: Range, edits: readonly Edit[]): Range {
	return edits.reduce((place, edit) => {
		const end = edit.from + edit.insert.length;
		const delta = end - edit.to;
		let { from, to } = place;
		if (edit.to <= place.from) from += delta;
		else if (edit.from < place.from) from = end;
		if (edit.from < place.to) to = edit.to <= to ? to + delta : edit.from;
		return { from, to: Math.max(from, to) };
	}, range);
}

export function lengthAdded(edits: readonly Edit[]): number {
	return edits.reduce(
		(sum, { from, to, insert }) => sum + insert.length - (to - from),
		0,
	);
}

export function marksCutBy(
	root: Readonly<Root>,
	markdown: string,
	selected: Range,
) {
	const first = nodesAround(root, selected.from);
	const last = nodesAround(root, selected.to);
	const start = first.findIndex((node, index) => node !== last[index]);
	const both = first.slice(0, start === -1 ? first.length : start);
	const shared = marksOf(both, markdown);
	const isInText = shared.every(
		({ content }) => selected.to > content.from && selected.from < content.to,
	);
	const contents = isInText ? shared.map(({ content }) => content) : [];
	return {
		range: {
			from: Math.max(selected.from, ...contents.map(({ from }) => from)),
			to: Math.min(selected.to, ...contents.map(({ to }) => to)),
		},
		isInText,
		isInCode: both.some(({ type }) => type === "code" || type === "inlineCode"),
		shared: shared.length,
		starts: marksOf(first, markdown),
		ends: marksOf(last, markdown),
	};
}

function marksAt(
	markdown: string,
	offset: number,
	side: Side,
	shift: number,
): Mark[] {
	const isBefore = side === "before";
	const marks: Mark[] = [];
	let node: Nodes | undefined = bodyIn(markdown);
	while (node && "children" in node) {
		const children: Nodes[] = node.children;
		node = marks.length
			? children.at(isBefore ? -1 : 0)
			: children.find((child) => {
					const { from, to } = rangeOf(child);
					return isBefore
						? from < offset && offset <= to
						: from <= offset && offset < to;
				});
		const mark = node && markOf(node, markdown);
		const edge = isBefore ? mark?.to : mark?.from;
		if (mark && (marks.length || edge === offset)) marks.push(mark);
		else if (marks.length) break;
	}
	const moved = ({ from, to }: Range) => ({
		from: from + shift,
		to: to + shift,
	});
	return marks.map((mark) => ({
		...mark,
		...moved(mark),
		content: moved(mark.content),
	}));
}

function inLine(markdown: string): string {
	return `x ${markdown.replace(/(?<=\n[ \t>]*)>/g, " ")}`;
}

function joining(
	markdown: string,
	at: number,
	definitions: string,
	inserted?: Side,
	first?: number,
): Edit[] {
	const end = markdown.slice(0, at).replace(ENDS_IN_SPACE, "").length;
	const start =
		markdown.length - markdown.slice(at).replace(STARTS_WITH_SPACE, "").length;
	const gap = markdown.slice(end, start);
	const spaces =
		inserted === "before" ? at - end : inserted === "after" ? start - at : 0;
	const runOn = spaces && Math.min(spaces, gap.length - 1);
	if ((gap && !runOn) || /\n\s*\n/.test(gap)) return [];
	const isMarkAround = {
		before: /[*_~`\])]/.test(markdown[end - 1] ?? ""),
		after: /[*_~`[]/.test(markdown[start] ?? ""),
	};
	if (inserted ? !isMarkAround[inserted] : !isMarkAround.before) return [];
	const head =
		first === undefined
			? markdown.slice(0, end)
			: inLine(markdown.slice(first, end));
	const lefts = marksAt(
		`${head}\n\n${definitions}`,
		head.length,
		"before",
		end - head.length,
	);
	const tail = inLine(markdown.slice(start));
	const rights = marksAt(`${tail}\n\n${definitions}`, 2, "after", start - 2);
	const keys = (marks: Mark[]) =>
		marks
			.map(({ key }) => key)
			.sort()
			.join();
	let depth = Math.min(runOn || lefts.length, lefts.length, rights.length);
	while (keys(lefts.slice(0, depth)) !== keys(rights.slice(0, depth))) depth--;
	const surplus = {
		from: inserted === "before" ? at - runOn : at,
		to: inserted === "before" ? at : at + runOn,
		insert: "",
	};
	const spaced = runOn ? [surplus] : [];
	const left = lefts[depth - 1];
	const right = rights[depth - 1];
	if (!left || !right) {
		const isMarked = (inserted === "before" ? lefts : rights).length > 0;
		return isMarked ? spaced : [];
	}
	const content =
		markdown.slice(left.content.from, left.content.to) +
		gap.slice(runOn) +
		markdown.slice(right.content.from, right.content.to);
	const outer = lefts.slice(0, depth).flatMap((mark, index) => {
		const twin = rights[index];
		if (!twin || twin.key !== mark.key) return [];
		const close = { from: twin.content.to, to: twin.to };
		const open = { from: mark.from, to: mark.content.from };
		const written = {
			open: markdown.slice(open.from, open.to),
			close: markdown.slice(close.from, close.to),
		};
		const isLast = mark === left;
		if (isLast && mark.isCode) {
			const [one, other] = [mark.around(content), twin.around(content)];
			Object.assign(written, one.open.length < other.open.length ? one : other);
		}
		if (isLast && written.close === `][${content}]`) written.close = "]";
		if (written.close.startsWith("_")) written.open = written.close;
		if (written.open.startsWith("_")) written.close = written.open;
		return [
			{ ...open, insert: written.open },
			{ ...close, insert: written.close },
		];
	});
	const inner = [
		{ from: left.content.to, to: end, insert: "" },
		...spaced,
		{ from: start, to: right.content.from, insert: "" },
	];
	return [...outer.flatMap((edit) => trimmed(markdown, edit)), ...inner].sort(
		(one, other) => other.from - one.from,
	);
}

export function joinedAt(
	markdown: string,
	inserted: Range,
	definitions: string,
	isVerbatim: boolean,
): Edit[] {
	if (inserted.from === inserted.to)
		return joining(markdown, inserted.from, definitions);
	const last = joining(
		markdown,
		inserted.to,
		definitions,
		isVerbatim ? "before" : undefined,
		inserted.from,
	);
	const first = joining(
		applied(markdown, last),
		inserted.from,
		definitions,
		isVerbatim ? "after" : undefined,
	);
	return [...last, ...first];
}
