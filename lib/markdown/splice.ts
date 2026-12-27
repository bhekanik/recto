import type { Definition, Nodes, Root } from "mdast";

import {
	applied,
	bodyIn,
	cutAfter,
	cutBefore,
	type Edge,
	type Edit,
	follow,
	joinedAt,
	lengthAdded,
	type Mark,
	marksCutBy,
	type Range,
	rangeOf,
	withStars,
} from "./cut-marks";
import { bodyOf, headerLength } from "./frontmatter";
import { parseMarkdown, readTree } from "./parse";
import { stringifyMdast } from "./serialize";
import {
	charactersIn,
	parsePassage,
	readVisible,
	TEXT_BLOCKS,
	textOf,
} from "./visible-text";

type Block = Range & { kind: string; start: number; code: string | null };
type Area = Range & { kind: string; isText: boolean };
type Unit = Range & { isList: boolean };
type Shown = Range & {
	text: string;
	marks: string;
	kind: string;
	/** The kind of the block that holds it. */
	block: string;
	isObject: boolean;
};
type Reading = {
	markdown: string;
	tree: Root;
	/** `tree` without its frontmatter. */
	root: Readonly<Root>;
	blocks: Block[];
	areas: Area[];
	shown: Shown[];
};
type Splice = {
	markdown: string;
	edits: Edit[];
	split: number;
};
type Rules = {
	isVerbatim?: boolean;
	/** The marks around the range must still hold all of the new text. */
	isHeld?: boolean;
};

export type Surroundings = {
	draft: string;
	definitions: string;
	/** What to add to a place in `draft` to get the place in the document. */
	shift: number;
	/** Reads each text once, however often it is asked for. */
	read: typeof read;
};

const ESCAPED_OR_SIGN =
	/\\[!-/:-@[-`{-~]|&(?:#x?[\da-f]+|[a-z][a-z\d]*);|[!-/:-@[-`{-~]/gi;
const NUMBERED_CHARACTER = /(?<!\\)&#x[\dA-F]+;/;
const BLOCK_MARK = /^(?:#{1,6}|[-*+>]|\d{1,9}[.)])[ \t]/;
const MARKED_LINE = /\n[ \t]*(?=(?:#{1,6}|[-*+>]|\d{1,9}[.)])[ \t])/g;
const LINE_START = /(?:^|\n)[ \t>]*$/;
const CHARACTER_BETWEEN = /(?<=[\p{L}\p{M}\p{N}])[*~](?=[\p{L}\p{N}])/gu;
const EMPTY_TAG = /^<(?:br|hr|img|input|wbr)\b|\/>$/i;
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;
const BLANK_LINE = /\n[ \t]*\r?\n/;
const BLANK_LINE_AT_END = /\n[ \t]*\r?\n$/;
const BLANK_LINE_AT_START = /^[ \t]*\r?\n[ \t]*(?:\r?\n|$)/;
/** The order in which Rich writes marks that hold the same words. */
const RICH_ORDER = [
	["emphasis"],
	["strong"],
	["link", "linkReference"],
	["delete"],
	["inlineCode"],
];
const OBJECTS = new Set([
	"image",
	"imageReference",
	"footnoteReference",
	"html",
	"thematicBreak",
]);

function showsAnything(node: Nodes): boolean {
	if ("children" in node) return node.children.some(showsAnything);
	return OBJECTS.has(node.type) || textOf(node).trim() !== "";
}

function read(markdown: string): Reading {
	const tree = parseMarkdown(markdown);
	const root = bodyOf(tree, markdown);
	const blocks: Block[] = [];
	const areas: Area[] = [];
	const objects: Shown[] = [];
	const walk = (node: Nodes, outer: string, block?: string) => {
		const range = rangeOf(node);
		const kind = `${outer}/${node.type}${"depth" in node ? node.depth : ""}${
			"ordered" in node ? node.ordered : ""
		}${"checked" in node ? node.checked : ""}`;
		const [first = node] = "children" in node ? node.children : [];
		const isText = TEXT_BLOCKS.has(node.type);
		if (!block && outer) areas.push({ ...range, kind, isText });
		if (isText)
			blocks.push({
				...range,
				kind,
				start: rangeOf(first).from,
				code: node.type === "code" ? node.value : null,
			});
		const isLink = node.type === "link" || node.type === "linkReference";
		if (OBJECTS.has(node.type) || (isLink && !showsAnything(node)))
			objects.push({
				...range,
				text: `${node.type} ${"url" in node ? node.url : ""}${
					"identifier" in node ? node.identifier : ""
				}${"value" in node ? node.value : ""}`,
				marks: "",
				kind,
				block: block ?? kind,
				isObject: true,
			});
		if ("children" in node)
			for (const child of node.children)
				walk(child, kind, block ?? (isText ? kind : undefined));
	};
	walk(root, "");
	let next = 0;
	const characters = charactersIn(markdown, markdown, root).map((shown) => {
		while ((blocks[next]?.to ?? markdown.length) <= shown.from) next++;
		const kind = blocks[next]?.kind ?? "";
		return { ...shown, kind, block: kind, isObject: false };
	});
	const shown = [...characters, ...objects];
	if (objects.length) shown.sort((one, other) => one.from - other.from);
	return { markdown, tree, root, blocks, areas, shown };
}

function readerOf(): typeof read {
	const known = new Map<string, Reading>();
	return (markdown) => {
		const reading = known.get(markdown) ?? read(markdown);
		known.set(markdown, reading);
		return reading;
	};
}

function textIn(shown: readonly Pick<Shown, "text">[]): string {
	return shown.map(({ text }) => text).join("");
}

function readingsOf(
	text: string,
	definitions: string,
	isInCode: boolean,
): Pick<Shown, "text" | "marks">[][] {
	if (!text.trim()) return [[]];
	const after = (lead: string, text: string) =>
		read(`${lead}${text}\n\n${definitions}`).shown.filter(
			({ from }) => from >= lead.length && from < lead.length + text.length,
		);
	const readings = [
		after("x\n\n", text),
		after("x ", text),
		after("1. x ", text),
		after("x ", text.replace(/\n[ \t>]+/g, "\n")),
	];
	const code = [{ text: text.replace(/\s/g, ""), marks: "" }];
	return isInCode ? [...readings, code] : readings;
}

function typeOf(kind: string): string {
	return kind.slice(kind.lastIndexOf("/"));
}

function keepsBlocks(
	old: Reading,
	now: Reading,
	range: Range,
	text: string,
): boolean {
	const isInLine = (from: number, to: number) =>
		!old.markdown.slice(from, to).includes("\n");
	const isLineStart = (at: number) => at === 0 || old.markdown[at - 1] === "\n";
	const isWholeLines = isLineStart(range.from) && isLineStart(range.to);
	const idOf = ({ kind, code, start, to }: Block, shift = 0) =>
		[kind, code ?? start + shift, to + shift].join(" ");
	const written = new Set(now.blocks.map((block) => idOf(block)));
	const growth = now.markdown.length - old.markdown.length;
	return old.blocks.every((block) => {
		const isBefore = block.to <= range.from;
		if (!isBefore && block.from < range.to) return true;
		const mayJoin = isBefore
			? text.trim() || isInLine(block.to, range.from)
			: text.trim() || (!isWholeLines && isInLine(range.to, block.from));
		return (
			(block.code === null && mayJoin) ||
			written.has(idOf(block, isBefore ? 0 : growth))
		);
	});
}

function isSound(
	old: Reading,
	written: Reading,
	range: Range,
	text: string,
	isInText: boolean,
	readings: ReturnType<typeof readingsOf>,
): boolean {
	const now = written.shown;
	const before = old.shown.filter(({ to }) => to <= range.from);
	const after = old.shown.filter(({ from }) => from >= range.to);
	const start = now.length - after.length;
	if (start < before.length || !keepsBlocks(old, written, range, text))
		return false;

	const isInOneBlock =
		!text.includes("\n") &&
		old.blocks.some(({ start, to }) => start <= range.from && range.to <= to);
	const joined = old.blocks.find(
		({ from, to }) => from <= range.to && range.to <= to,
	);
	const targetless = (marks: string) =>
		marks.replace(/<link [^>]*>/g, "<link>");
	const isSame = (one: Shown, other: Shown | undefined) =>
		one.text === other?.text &&
		(one.marks === other.marks ||
			(!isInText && targetless(one.marks) === targetless(other.marks)));
	const isSameKind = (one: Shown, other: Shown | undefined) =>
		one.kind === other?.kind ||
		(!isInOneBlock &&
			(one.from < (joined?.to ?? 0) ||
				typeOf(one.kind) === typeOf(other?.kind ?? "")));
	const isKept =
		before.every(
			(shown, index) =>
				isSame(shown, now[index]) && shown.kind === now[index]?.kind,
		) &&
		after.every(
			(shown, index) =>
				isSame(shown, now[start + index]) &&
				isSameKind(shown, now[start + index]),
		);
	if (!isKept) return false;

	const added = now.slice(before.length, start);
	const replaced = old.shown.slice(
		before.length,
		old.shown.length - after.length,
	);
	const [object] = replaced;
	const isInObject =
		replaced.length === 1 &&
		object?.isObject &&
		object.from < range.from &&
		range.to < object.to;
	return isInObject
		? added.length === 1 && typeOf(added[0]?.kind ?? "") === typeOf(object.kind)
		: replaced.length + added.length === 0 ||
				readings.some(
					(reading) =>
						textIn(reading) === textIn(added) &&
						reading.every(({ marks }, index) =>
							(marks.match(/<[^>]*>/g) ?? []).every((mark) =>
								added[index]?.marks.includes(mark),
							),
						),
				);
}

function encodedEnds(text: string): string[] {
	const encoded = (character: string) =>
		`&#x${character.codePointAt(0)?.toString(16).toUpperCase()};`;
	const [first = "", ...rest] = text;
	const last = rest.pop();
	if (last === undefined) return [encoded(first)];
	const middle = rest.join("");
	return [
		encoded(first) + middle + last,
		first + middle + encoded(last),
		encoded(first) + middle + encoded(last),
	];
}

function splitsCharacter({ shown }: Reading, markdown: string, at: number) {
	return shown.some(
		({ from, to, isObject }) =>
			!isObject &&
			from < at &&
			at < to &&
			/^(?:&|\\[^\r\n])/.test(markdown.slice(from, to)),
	);
}

function holds(
	old: Reading,
	written: Reading,
	selected: Range,
	inserted: Range,
): boolean {
	const around = ({ root, markdown }: Reading, range: Range) => {
		const { starts, shared } = marksCutBy(root, markdown, range);
		return starts.slice(0, shared).map(({ key, from, content, to }) => {
			const end = markdown.length - to;
			return [key, from, content.from - from, end].join(" ");
		});
	};
	const now = around(written, inserted);
	return around(old, selected).every((mark, index) => mark === now[index]);
}

function spliceIn(
	{ draft: markdown, definitions, read }: Omit<Surroundings, "shift">,
	selected: Range,
	text: string,
	{ isVerbatim = false, isHeld = false }: Rules,
): Splice | null {
	const old = read(markdown);
	if (
		splitsCharacter(old, markdown, selected.from) ||
		splitsCharacter(old, markdown, selected.to)
	)
		return null;
	const { range, isInText, isInCode, shared, starts, ends } = marksCutBy(
		old.root,
		markdown,
		selected,
	);
	const all = readingsOf(text, definitions, isInCode);
	const readings = isHeld && isInCode ? all.slice(-1) : all;
	const canEncode = text && isInText && !isVerbatim;
	const inserts = [text, ...(canEncode ? encodedEnds(text) : [])];
	const isExact = range.from === selected.from && range.to === selected.to;
	if (isVerbatim && !isExact) return null;
	const tried = new Set<string>();
	const levels = isInText && !isHeld ? shared : 0;
	for (let split = 0; split <= levels; split++)
		for (const mark of [(one: Mark) => one, withStars]) {
			const marksIn = (marks: Mark[]) =>
				marks.slice(shared - split).map((one) => mark(one, markdown));
			const before = cutBefore(markdown, marksIn(starts), range.from);
			const after = cutAfter(markdown, marksIn(ends), range.to);
			for (const insert of inserts) {
				const edits = [
					...after.edits.toReversed(),
					{ ...range, insert },
					...before.edits.toReversed(),
				];
				const start = range.from + lengthAdded(before.edits);
				const plain = applied(markdown, edits);
				const inserted = { from: start, to: start + insert.length };
				const seams =
					isInCode && !split
						? []
						: joinedAt(plain, inserted, definitions, isVerbatim);
				for (const joins of seams.length ? [seams, []] : [[]]) {
					const written = applied(plain, joins);
					if (tried.has(written)) continue;
					tried.add(written);
					const now = read(written);
					if (
						isSound(old, now, range, text, isInText, readings) &&
						(!isHeld || holds(old, now, range, follow(inserted, joins)))
					)
						return {
							markdown: written,
							edits: [...edits, ...joins],
							split,
						};
				}
			}
		}
	return null;
}

function standaloneDefinition(node: Definition, raw: string): string | null {
	if (!/[\r\n]/.test(raw)) return raw;
	const suffix = stringifyMdast({
		type: "root",
		children: [{ ...node, identifier: "x", label: "x" }],
	})
		.replace(/\r?\n$/, "")
		.slice("[x]".length);
	const source = `[ ${node.identifier} ]${suffix}`;
	const { children } = parseMarkdown(source);
	const [copy] = children;
	return children.length === 1 &&
		copy?.type === "definition" &&
		copy.identifier === node.identifier &&
		copy.url === node.url &&
		copy.title === node.title
		? source
		: null;
}

function definitionsIn(root: Readonly<Root>, markdown: string) {
	const definitions: (Range & {
		identifier: string;
		source: string | null;
		isNote: boolean;
	})[] = [];
	const walk = (node: Nodes, nested = false) => {
		if (node.type === "definition" || node.type === "footnoteDefinition") {
			const { identifier } = node;
			const { from, to } = rangeOf(node);
			const raw = markdown.slice(from, to);
			const isNote = node.type === "footnoteDefinition";
			const source = isNote
				? `[^${identifier}]: x`
				: nested
					? standaloneDefinition(node, raw)
					: raw;
			definitions.push({ from, to, identifier, source, isNote });
		}
		if ("children" in node && !TEXT_BLOCKS.has(node.type))
			for (const child of node.children) walk(child, node.type !== "root");
	};
	walk(root);
	return definitions;
}

/** `text` in the letters an `identifier` has, with no spaces or quote marks. */
function labelled(text: string): string {
	return text
		.replaceAll("\0", "\uFFFD")
		.toLowerCase()
		.toUpperCase()
		.toLowerCase()
		.replace(/[\s>]+/g, "");
}

function isApart(markdown: string, one: Range, other: Range): boolean {
	return (
		BLANK_LINE_AT_END.test(markdown.slice(one.to, other.from)) &&
		!/\s/.test(markdown[other.from] ?? "")
	);
}

function unitsIn(root: Readonly<Root>, markdown: string): Unit[] {
	const placeOf = (node: Nodes): Range => {
		const { from, to } = rangeOf(node);
		return { from: markdown.lastIndexOf("\n", from - 1) + 1, to };
	};
	const partsOf = (node: Nodes): Nodes[] =>
		(node.type === "list" || node.type === "blockquote") && node.children.length
			? node.children.flatMap(partsOf)
			: [node];
	const units = root.children.flatMap((node): Unit[] => {
		const isList = ["list", "blockquote", "footnoteDefinition"].includes(
			node.type,
		);
		return partsOf(node).map((part) => ({ ...placeOf(part), isList }));
	});
	const last = units.at(-1);
	if (last) last.to = markdown.length;
	return units;
}

function surroundingsOf(
	markdown: string,
	units: readonly Unit[],
	definitions: ReturnType<typeof definitionsIn>,
	range: Range,
	texts: readonly string[],
	isLocal = false,
) {
	const first = units.findLastIndex(({ from }) => from <= range.from);
	const last = units.findIndex(({ to }) => to >= range.to);
	const [start, stop] = [units[first], units[last]];
	const mayReachFar =
		!start ||
		!stop ||
		[markdown.slice(range.from, range.to), ...texts].some((part) =>
			DEFINITION.test(part),
		) ||
		definitions.some(({ from, to }) => from < stop.to && start.from < to);
	const isWide = mayReachFar && !isLocal;

	const [previous, next] = [units[first - 1], units[last + 1]];
	const isLed =
		previous &&
		start &&
		(previous.isList || !isApart(markdown, previous, start));
	const isFollowed =
		next && stop && (next.isList || !isApart(markdown, stop, next));
	const from = isWide || !start ? 0 : isLed ? previous.from : start.from;
	const to = isWide || !stop ? markdown.length : isFollowed ? next.to : stop.to;
	const slice = markdown.slice(from, to);
	const before = markdown.slice(from, range.from);
	const after = markdown.slice(range.to, to);
	const known = labelled(
		slice + texts.map((text) => before + text + after).join(""),
	);
	const used = definitions.filter(({ identifier }) =>
		known.includes(`${labelled(identifier)}]`),
	);
	if (used.some(({ source }) => source === null)) {
		return {
			isWide: true,
			first,
			last,
			start,
			stop,
			from: 0,
			to: markdown.length,
			slice: markdown,
			sources: markdown,
			lead: "",
			tail: "\n\nx",
		};
	}
	const sources = used.map(({ source }) => source).join("\n\n");
	const lead = from === 0 ? "" : "x\n\n";
	const tail = `\n\nx${isWide ? "" : `\n\n${sources}`}`;
	return {
		isWide,
		first,
		last,
		start,
		stop,
		from,
		to,
		slice,
		sources,
		lead,
		tail,
	};
}

/**
 * The blocks around `range` as a draft of their own, with the link definitions
 * that they and `texts` use. A change in the range can touch nothing else.
 */
export function surroundings(
	markdown: string,
	range: Range,
	texts: readonly string[],
	{ isLocal = false } = {},
): Surroundings {
	const root = bodyOf(readTree(markdown), markdown);
	const units = unitsIn(root, markdown);
	const definitions = definitionsIn(root, markdown);
	const isAround = ({ from, to }: Range) =>
		from <= range.from && range.to <= to;
	const { from, slice, sources, lead, tail } = surroundingsOf(
		markdown,
		units,
		definitions.filter((one) => !(one.isNote || isLocal) || !isAround(one)),
		range,
		texts,
		isLocal,
	);
	return {
		draft: lead + slice + tail,
		definitions: sources,
		shift: from - lead.length,
		read: readerOf(),
	};
}

function splice(
	markdown: string,
	ranges: readonly Range[],
	text: string,
	isVerbatim: boolean,
): Splice | null {
	const root = bodyOf(readTree(markdown), markdown);
	const units = unitsIn(root, markdown);
	const definitions = definitionsIn(root, markdown);
	const edits: Edit[] = [];
	let split = 0;
	let written = markdown;
	let pending = [...ranges];
	for (let range = pending.pop(); range; range = pending.pop()) {
		const around = surroundingsOf(written, units, definitions, range, [text]);
		const { first, last, start, stop, from, to, slice, sources } = around;
		const { lead, tail } = around;
		const shift = from - lead.length;
		const spliced = spliceIn(
			{ draft: lead + slice + tail, definitions: sources, read },
			{ from: range.from - shift, to: range.to - shift },
			text,
			{ isVerbatim },
		);
		if (!spliced) return null;
		const steps = spliced.edits.map(({ from, to, insert }) => ({
			from: from + shift,
			to: to + shift,
			insert,
		}));
		edits.push(...steps);
		split = Math.max(split, spliced.split);
		pending = pending.map((earlier) => follow(earlier, steps));
		const now = spliced.markdown.slice(lead.length, -tail.length);
		written = written.slice(0, from) + now + written.slice(to);
		if (around.isWide || !start || !stop) {
			const rest = splice(written, pending, text, isVerbatim);
			return (
				rest && {
					markdown: rest.markdown,
					edits: [...edits, ...rest.edits],
					split: Math.max(split, rest.split),
				}
			);
		}
		const delta = now.length - slice.length;
		for (const unit of units.slice(last + 1)) {
			unit.from += delta;
			unit.to += delta;
		}
		const joined = { from: start.from, to: stop.to + delta };
		const isLeft = written.slice(joined.from, joined.to).trim() !== "";
		const touched = { ...joined, isList: true };
		units.splice(first, last - first + 1, ...(isLeft ? [touched] : []));
	}
	return { markdown: written, edits, split };
}

function areInOrder(markdown: string, ranges: readonly Range[]): boolean {
	return ranges.every(({ from, to }, index) => {
		const start = ranges[index - 1]?.from ?? 0;
		return start <= from && from <= to && to <= markdown.length;
	});
}

function checked(markdown: string, spliced: Splice | null): Splice | null {
	return spliced && applied(markdown, spliced.edits) === spliced.markdown
		? spliced
		: null;
}

export function spliceMarkdown(
	markdown: string,
	range: Range,
	text: string,
	{ isVerbatim = false } = {},
): Splice | null {
	if (!areInOrder(markdown, [range])) return null;
	const spliced = checked(
		markdown,
		splice(markdown, [range], text, isVerbatim),
	);
	return spliced && !takesTextIntoHeader(markdown, range, spliced)
		? spliced
		: null;
}

function takesTextIntoHeader(
	markdown: string,
	range: Range,
	{ markdown: written, edits }: Splice,
): boolean {
	const header = headerLength(written);
	return header > follow(range, edits).to && !headerLength(markdown);
}

function isBlockMarked(markdown: string, { from, to }: Range): boolean {
	return (
		LINE_START.test(markdown.slice(0, from)) &&
		BLOCK_MARK.test(markdown.slice(from, to))
	);
}

/**
 * Whether each block outside `range` is still as it was, and also the block
 * around `range` when it is in one block of text.
 */
function keepsOthers(
	old: Reading,
	now: Reading,
	range: Range,
	inserted: Range,
): boolean {
	const idOf = ({ kind, from, to }: Area) => `${kind} ${from} ${to}`;
	const areas = new Set(now.areas.map(idOf));
	const growth = now.markdown.length - old.markdown.length;
	const isInOne =
		old.areas.filter(
			({ isText, from, to }) => isText && from < range.to && range.from < to,
		).length === 1;
	return old.areas.every((area) => {
		const { kind, isText } = area;
		const [from, to] = [area.from + growth, area.to + growth];
		if (area.to <= range.from) return areas.has(idOf(area));
		if (area.from >= range.to) return areas.has(idOf({ ...area, from, to }));
		const isBefore = area.from < range.from;
		const isAfter = area.to > range.to;
		if (!isInOne || !isText || (!isBefore && !isAfter)) return true;
		return now.areas.some(
			(one) =>
				one.kind === kind &&
				(isBefore ? one.from === area.from : one.from <= inserted.to) &&
				(isAfter ? one.to === to : one.to >= inserted.from),
		);
	});
}

function richOrder({ type }: Nodes): number {
	return RICH_ORDER.findIndex((types) => types.includes(type));
}

function ordersIn(node: Nodes): number[] {
	const inner = "children" in node ? node.children.flatMap(ordersIn) : [];
	return [richOrder(node), ...inner].filter((order) => order >= 0);
}

/**
 * Whether Rich keeps the marks in `inserted` as they are written. It joins
 * marks of one kind that hold or touch each other, and it has its own order
 * for marks that hold the same words.
 */
function isKeptByRich(root: Readonly<Root>, inserted: Range): boolean {
	const isOwn = (node: Nodes | undefined) => {
		if (!node) return false;
		const { from, to } = rangeOf(node);
		return inserted.from <= from && to <= inserted.to;
	};
	const isKept = (node: Nodes, outer: number[], isAlone: boolean): boolean => {
		const order = richOrder(node);
		const isMark = order >= 0;
		if (isMark && isOwn(node)) {
			if (outer.includes(order)) return false;
			if (isAlone && order < (outer.at(-1) ?? 0)) return false;
		}
		if (!("children" in node)) return true;
		const children: Nodes[] = node.children;
		const marks = isMark ? [...outer, order] : outer;
		return children.every((child, index) => {
			const next = children[index + 1];
			const isTouching =
				next &&
				(isOwn(child) || isOwn(next)) &&
				richOrder(child) >= 0 &&
				richOrder(next) >= 0;
			const inNext = isTouching ? ordersIn(next) : [];
			return (
				!ordersIn(child).some((one) => inNext.includes(one)) &&
				isKept(child, marks, isMark && children.length === 1)
			);
		});
	};
	return isKept(root, [], false);
}

function tagOf({ isObject, text }: Shown): string {
	return (isObject && /^html (?!\s*<!--)([\s\S]*)/.exec(text)?.[1]) || "";
}

function tagsIn(shown: readonly Shown[]): string[] {
	return shown.map(tagOf).filter(Boolean);
}

/** The tags in `tags` without a partner, in their order. */
function openTags(tags: readonly string[]): string {
	const open: string[] = [];
	for (const tag of tags) {
		const [, slash = "", name = ""] = /^<(\/?)([a-z][\w-]*)/i.exec(tag) ?? [];
		if (EMPTY_TAG.test(tag)) continue;
		if (slash && open.at(-1) === name) open.pop();
		else open.push(slash + name);
	}
	return open.join();
}

/**
 * `text` with a backslash before each sign that is a character and not a mark:
 * a `*` or `~` between two letters or digits, and all in a tag not in `tags`.
 * `root` is `text` after `lead`, read as Markdown.
 */
function withCharacters(
	text: string,
	tags: readonly string[],
	root: Nodes,
	lead: number,
): string {
	const taken: Range[] = [];
	const edits: Edit[] = [];
	const walk = (node: Nodes) => {
		const { from, to } = rangeOf(node);
		const place = { from: from - lead, to: to - lead };
		const isLink = node.type === "link" || node.type === "linkReference";
		const last = isLink ? node.children.at(-1) : undefined;
		const isLabel =
			node.type === "linkReference" && node.referenceType !== "full";
		const isWhole = isLabel || (isLink && text[place.from] !== "[");
		if (last && !isWhole)
			taken.push({ ...place, from: rangeOf(last).to - lead });
		else if (isWhole || (node.type !== "text" && !("children" in node)))
			taken.push(place);
		if (node.type === "html" && !/^\s*<!--/.test(node.value))
			if (!tags.includes(node.value) && to - lead <= text.length)
				edits.push({
					...place,
					insert: node.value.replace(ESCAPED_OR_SIGN, (found) =>
						found.length > 1 ? found : `\\${found}`,
					),
				});
		if ("children" in node) node.children.forEach(walk);
	};
	walk(root);
	for (const { index, 0: sign } of text.matchAll(CHARACTER_BETWEEN))
		if (!taken.some(({ from, to }) => from <= index && index < to))
			edits.push({ from: index, to: index + 1, insert: `\\${sign}` });
	return applied(
		text,
		edits.sort((one, other) => other.from - one.from),
	);
}

/**
 * Put the wording `text` in `range` of `around`, written as Rich writes it.
 * Null unless the marks around it hold all of it, a reader sees all of its
 * words, and the blocks still show the same when they are written again.
 */
export function spliceWording(
	around: Surroundings,
	range: Range,
	text: string,
): Splice | null {
	const { draft, definitions } = around;
	const old = around.read(draft);
	const isBlock = isBlockMarked(draft, range);
	const { isInCode } = marksCutBy(old.root, draft, range);
	const lead = isBlock ? "" : "x ";
	const tags = tagsIn(
		old.shown.filter(({ from, to }) => range.from <= from && to <= range.to),
	);
	const inLine = bodyIn(`x ${text}\n\n${definitions}`);
	const typed = isInCode
		? text
		: withCharacters(text, tags, inLine, "x ".length);
	const alone = (wording: string) => `${lead}${wording}\n\n${definitions}`;
	const shownAlone = (wording: string) =>
		read(alone(wording)).shown.filter(
			({ from }) => lead.length <= from && from < lead.length + wording.length,
		);
	const asMarkdown = shownAlone(typed);
	const isPlain =
		!isBlock && asMarkdown.every(({ marks, isObject }) => !marks && !isObject);
	const escaped = typed
		.trim()
		.replace(ESCAPED_OR_SIGN, (found) =>
			found.length > 1 ? found : `\\${found}`,
		);
	const wanted = isPlain ? shownAlone(escaped) : asMarkdown;

	const put = (wording: string) => {
		const spliced = spliceIn(around, range, wording, {
			isVerbatim: true,
			isHeld: true,
		});
		if (!spliced) return null;
		const now = around.read(spliced.markdown);
		const inserted = follow(range, spliced.edits);
		const again = around.read(stringifyMdast(now.tree));
		const first = now.shown.findIndex(({ from }) => from >= inserted.from);
		const last = now.shown.findLastIndex(({ to }) => to <= inserted.to);
		return { spliced, now, again, inserted, first, last };
	};
	const written = () => {
		if (isInCode) return text;
		if (!isPlain) {
			const root = parseMarkdown(alone(typed));
			const children = root.children.filter(
				(child) => rangeOf(child).from < lead.length + typed.length,
			);
			return stringifyMdast({ ...root, children })
				.slice(lead.length)
				.trim();
		}
		const there = put(escaped);
		const from = there?.again.shown[there.first]?.from;
		const to = there?.again.shown[there.last]?.to;
		return there?.again.markdown.slice(from, to) ?? "";
	};

	const wording = written();
	const isApartFromText =
		BLANK_LINE_AT_END.test(`\n\n${draft.slice(0, range.from)}`) &&
		BLANK_LINE_AT_START.test(draft.slice(range.to));
	const isWritable =
		(isInCode || !NUMBERED_CHARACTER.test(wording)) &&
		(isApartFromText || !BLANK_LINE.test(wording));
	const there = wording && isWritable ? put(wording) : null;
	if (!there) return null;
	const { spliced, now, again, inserted, first, last } = there;
	const block = old.shown.find(({ from }) => from >= range.from)?.block;
	const added = now.shown.slice(first, last + 1);
	const start = (again.shown[first]?.from ?? 0) - (added[0]?.from ?? 0);
	const isSure =
		added.length > 0 &&
		(isInCode
			? textIn(added) === text.replace(/\s/g, "")
			: textIn(added) === textIn(wanted) &&
				wanted.every(({ marks }, index) =>
					added[index]?.marks.endsWith(marks),
				)) &&
		added.every((shown) => isBlock || shown.block === block) &&
		openTags(tagsIn(added)) === openTags(tags) &&
		keepsOthers(old, now, range, inserted) &&
		isKeptByRich(now.root, inserted) &&
		again.markdown.startsWith(wording, start + inserted.from) &&
		again.shown.length === now.shown.length &&
		now.shown.every(({ text, marks, kind }, index) => {
			const other = again.shown[index];
			return (
				text === other?.text && marks === other.marks && kind === other.kind
			);
		});
	return isSure ? spliced : null;
}

/** Put `text` in `range` of `draft`, the blocks around it, as it is written. */
export function spliceBack(
	around: Surroundings,
	range: Range,
	text: string,
): Splice | null {
	return spliceIn(around, range, text, { isVerbatim: true });
}

export function fitsAsWritten(
	around: Surroundings,
	range: Range,
	text: string,
): boolean {
	const { draft, read } = around;
	const written = draft.slice(0, range.from) + text + draft.slice(range.to);
	if (spliceBack(around, range, text)?.markdown !== written) return false;
	const old = read(draft);
	const now = read(written);
	const defined = new Set(
		definitionsIn(now.root, written).map(({ source }) => source),
	);
	const keepsDefinitions = definitionsIn(old.root, draft).every(({ source }) =>
		defined.has(source),
	);
	if (!keepsDefinitions) return false;
	const growth = written.length - draft.length;
	const placeOf = ({ from, to, text, marks, kind }: Shown, shift = 0) =>
		JSON.stringify([from + shift, to + shift, text, marks, kind]);
	const places = new Set(now.shown.map((shown) => placeOf(shown)));
	return old.shown.every((shown) => {
		if (shown.to <= range.from) return places.has(placeOf(shown));
		if (shown.from >= range.to) return places.has(placeOf(shown, growth));
		return true;
	});
}

export function spliceOut(
	markdown: string,
	ranges: readonly Range[],
): Splice | null {
	if (!areInOrder(markdown, ranges)) return null;
	const apart: Range[] = [];
	for (const { from, to } of ranges) {
		const last = apart.at(-1);
		if (last && from <= last.to) last.to = Math.max(last.to, to);
		else apart.push({ from, to });
	}
	return checked(markdown, splice(markdown, apart, "", true));
}

function balanced(
	root: Readonly<Root>,
	markdown: string,
	selected: Range,
	split = 0,
) {
	const { range, shared, starts, ends } = marksCutBy(root, markdown, selected);
	const kept = shared - split;
	const [first, last] = [starts.slice(kept), ends.slice(kept)];
	const start = cutAfter(markdown, first, range.from);
	const end = cutBefore(markdown, last, range.to);
	const before = cutBefore(markdown, first, range.from);
	const after = cutAfter(markdown, last, range.to);
	const edits = [
		...end.edits.filter((edit) => edit.to > range.from).toReversed(),
		...start.edits.filter((edit) => edit.from < range.to).toReversed(),
	];
	const length = range.to - range.from + lengthAdded(edits);
	const runOn = (one: Edge, other: Edge) =>
		one.spaces || other.spaces ? Math.min(one.closed, other.closed) : 0;
	return {
		text: applied(markdown, edits).slice(range.from, range.from + length),
		before: runOn(before, start),
		after: runOn(end, after),
	};
}

export function passageIn(markdown: string, selected: Range): string {
	const root = bodyOf(readTree(markdown), markdown);
	return balanced(root, markdown, selected).text;
}

export function wordingIn(
	{ draft, read }: Surroundings,
	passage: Range,
	split: number,
): string {
	const { text, before, after } = balanced(
		read(draft).root,
		draft,
		passage,
		split,
	);
	return " ".repeat(before) + text + " ".repeat(after);
}

/**
 * `text`, a wording of `passage`, as a reader sees it there, with the mark of
 * its block. `original` is the first wording.
 */
export function shownWording(
	markdown: string,
	passage: Range,
	text: string,
	original: string,
): string {
	const root = bodyOf(readTree(markdown), markdown);
	if (marksCutBy(root, markdown, passage).isInCode) return text;
	const isOnShow = markdown.slice(passage.from, passage.to) === text;
	const lead = "x ";
	const line = (isOnShow ? passageIn(markdown, passage) : text).replace(
		MARKED_LINE,
		" ",
	);
	const wording = isOnShow
		? line
		: withCharacters(
				line,
				tagsIn(read(lead + original).shown),
				parsePassage(lead + line, markdown),
				lead.length,
			);
	const shown = readVisible(lead + wording, markdown).text.slice(lead.length);
	return shown.trim() || text;
}
