import type { Nodes, Root } from "mdast";

import { knownTree, parseMarkdown, readTree } from "./parse";
import { stringifyMdast, writtenBlocks } from "./serialize";
import { charactersShown, isBareLink, unitsOf } from "./visible-text";

type Range = { from: number; to: number };
type Pair = { from: Range; to: Range };
type Parent = Extract<Nodes, { children: unknown }>;
type Step = { shown: Parent; wanted: Parent; index: number };
type Side = "shown" | "wanted";
type Draft = {
	text: string;
	root: Readonly<Root>;
	placeOf: (block: Nodes) => Range;
	isOnlyBlocks: boolean;
};
type Block = { node: Nodes; text: string; shift: number };
type Context = {
	block: () => Block | null;
	replace: (range: Range, standIn: string) => string | null;
};

const STAND_INS = ["x", " x "];
const INTERCHANGEABLE_MARK = /\\?[*_+-]/g;
const CONTAINERS = new Set<Nodes["type"]>([
	"root",
	"list",
	"listItem",
	"blockquote",
	"footnoteDefinition",
	"table",
]);
const MARKS = new Set<Nodes["type"]>([
	"emphasis",
	"strong",
	"delete",
	"link",
	"linkReference",
	"inlineCode",
]);
const KEEPS_SPACES = new Set<Nodes["type"]>(["code", "inlineCode", "break"]);

function sourceOf(node: Nodes): Range {
	return {
		from: node.position?.start.offset ?? 0,
		to: node.position?.end.offset ?? 0,
	};
}

function isPosition(offset: number, { from, to }: Range): boolean {
	return from <= offset && offset <= to;
}

function offsetsOf(
	offset: number,
	pairs: readonly Pair[],
	shown: string,
	wanted: string,
	edge: "from" | "to",
): number[] {
	const other = edge === "from" ? "to" : "from";
	const same: number[] = [];
	const near: number[] = [];
	let before = { from: 0, to: 0 };
	let after = { from: shown.length, to: wanted.length };
	for (const { from, to } of pairs) {
		if (from[edge] === offset) same.unshift(to[edge]);
		else if (from[other] === offset) near.unshift(to[other]);
		else if (
			isPosition(offset, from) &&
			shown.slice(from.from, from.to) === wanted.slice(to.from, to.to)
		)
			same.unshift(to.from + offset - from.from);
		for (const side of ["from", "to"] as const) {
			if (from[side] <= offset && from[side] >= before.from)
				before = { from: from[side], to: to[side] };
			if (from[side] >= offset && from[side] < after.from)
				after = { from: from[side], to: to[side] };
		}
	}
	const isShared = (start: number, end: number, target: number) =>
		target >= 0 &&
		shown.slice(start, end) === wanted.slice(target, target + end - start);
	const forward = before.to + offset - before.from;
	const backward = after.to - (after.from - offset);
	if (isShared(before.from, offset, before.to)) near.push(forward);
	if (isShared(offset, after.from, backward)) near.push(backward);
	near.push(edge === "from" ? after.to : before.to);
	return [...new Set([...same, ...near])];
}

function isContainer(node: Nodes | undefined): node is Parent {
	return node !== undefined && "children" in node && CONTAINERS.has(node.type);
}

function isAligned(node: Parent, twin: Parent): boolean {
	return (
		node === twin ||
		(node.children.length === twin.children.length &&
			node.children.every(
				({ type }, index) => type === twin.children[index]?.type,
			))
	);
}

function parsed(text: string): Draft {
	return {
		text,
		root: readTree(text),
		placeOf: sourceOf,
		isOnlyBlocks: false,
	};
}

function writtenFrom(source: string, text: string): Draft | null {
	const root = knownTree(source);
	const written = root && writtenBlocks(root);
	if (!root || written?.markdown !== text) return null;
	const placeOf = (block: Nodes) =>
		block === root
			? { from: 0, to: text.length }
			: (written.placeOf(block) ?? { from: 0, to: 0 });
	return { text, root, placeOf, isOnlyBlocks: true };
}

function lineOf(node: Nodes, { text, placeOf }: Draft): number {
	const { from } = placeOf(node);
	return from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
}

function endOfFirstRow(table: Nodes, draft: Draft): number {
	const row = "children" in table ? table.children[1] : undefined;
	return row ? lineOf(row, draft) - 1 : draft.placeOf(table).to;
}

function endOfFirstBlock(node: Nodes, draft: Draft): number {
	if (node.type === "table") return endOfFirstRow(node, draft);
	const first = isContainer(node) ? node.children[0] : undefined;
	return first ? endOfFirstBlock(first, draft) : draft.placeOf(node).to;
}

function blockAt(node: Nodes, type: Nodes["type"], from: number): Nodes | null {
	if (node.type === type && sourceOf(node).from === from) return node;
	const child = isContainer(node)
		? node.children.findLast((child) => sourceOf(child).from <= from)
		: undefined;
	return child ? blockAt(child, type, from) : null;
}

function endOfBlock(steps: readonly Step[], side: Side, draft: Draft): number {
	const last = steps.at(-1);
	const block = last?.[side].children[last.index];
	if (!last || !block) return draft.text.length;
	return last[side].type === "table" && last.index === 0
		? endOfFirstRow(last[side], draft)
		: draft.placeOf(block).to;
}

function contextAround(
	draft: Draft,
	side: Side,
	before: readonly Step[],
	after: readonly Step[],
): Context {
	const { text, placeOf } = draft;
	let lead = "";
	let start = 0;
	let isOnMarkerLine = false;
	let number: Range = { from: 0, to: 0 };
	const copyTo = (to: number): string =>
		number.to === number.from || to < number.to
			? text.slice(start, to)
			: text.slice(start, number.from) +
				"1".padStart(number.to - number.from, "0") +
				text.slice(number.to, to);
	for (const { index, ...step } of before) {
		const parent = step[side];
		const first = parent.children[0];
		const child = parent.children[index];
		if (index === 0 || !first || !child) {
			if (parent.type !== "list") isOnMarkerLine = parent.type === "listItem";
			continue;
		}
		const line = lineOf(child, draft);
		const { from } = placeOf(child);
		const isAlone = parent.type === "list" && !isOnMarkerLine;
		if (parent.type === "root") lead = "x\n\n";
		else if (parent.type === "table")
			lead += copyTo(endOfFirstRow(parent, draft) + 1);
		else if (!isAlone)
			lead += `${copyTo(endOfFirstBlock(first, draft))}\n${text.slice(line, from).trimEnd()}\n`;
		const digits = /^\d*/.exec(text.slice(from, from + 10))?.[0] ?? "";
		number = { from, to: from + (isAlone ? digits.length : 0) };
		start = line;
		isOnMarkerLine = parent.type === "list";
	}
	const end = endOfBlock(after, side, draft);
	const inner = before.at(-1);
	const node = inner?.[side].children[inner.index];
	return {
		block() {
			if (!node || !draft.isOnlyBlocks)
				return node ? { node, text, shift: 0 } : null;
			const alone = lead + copyTo(endOfBlock(before, side, draft));
			const shift = start - lead.length;
			const from = placeOf(node).from - shift;
			const found = blockAt(parseMarkdown(alone), node.type, from);
			return found && { node: found, text: alone, shift };
		},
		replace({ from, to }, standIn) {
			if (text.slice(from, start).trim() || text.slice(end, to).trim())
				return null;
			return lead + copyTo(from) + standIn + text.slice(to, end);
		},
	};
}

function isSameContext(typed: string, tidy: string): boolean {
	if (typed === tidy) return true;
	const tidied = stringifyMdast(parseMarkdown(typed));
	return (
		tidied === `${tidy}\n` ||
		tidied.replace(INTERCHANGEABLE_MARK, "*") ===
			stringifyMdast(parseMarkdown(tidy)).replace(INTERCHANGEABLE_MARK, "*")
	);
}

function pairsBetween(shown: Block, wanted: Block): Pair[] {
	const pairs: Pair[] = [];
	const add = (from: Range, to: Range) =>
		pairs.push({
			from: { from: from.from + shown.shift, to: from.to + shown.shift },
			to: { from: to.from + wanted.shift, to: to.to + wanted.shift },
		});
	const walk = (node: Nodes, twin: Nodes, isInBareLink = false) => {
		const from = sourceOf(node);
		const to = sourceOf(twin);
		add(from, to);
		const source = shown.text.slice(from.from, from.to);
		const twinSource = wanted.text.slice(to.from, to.to);
		if (source === twinSource) return;
		if ("children" in node && "children" in twin) {
			if (node.children.length === twin.children.length)
				node.children.forEach((child, index) => {
					const other = twin.children[index];
					if (other?.type === child.type)
						walk(child, other, isBareLink(node, source));
				});
		} else if ("value" in node && "value" in twin) {
			const characters = unitsOf(node, source, isInBareLink);
			const others = unitsOf(twin, twinSource, isInBareLink);
			if (node.value === twin.value && characters.length === others.length)
				characters.forEach((character, index) => {
					const other = others[index];
					if (other)
						add(
							{
								from: from.from + character.from,
								to: from.from + character.to,
							},
							{ from: to.from + other.from, to: to.from + other.to },
						);
				});
		}
	};
	walk(shown.node, wanted.node);
	return pairs;
}

function keepsSpaces(node: Nodes, range: Range): boolean {
	const { from, to } = sourceOf(node);
	if (to <= range.from || range.to <= from) return false;
	return (
		KEEPS_SPACES.has(node.type) ||
		("children" in node &&
			node.children.some((child) => keepsSpaces(child, range)))
	);
}

export function withoutPadding(markdown: string, range: Range): Range {
	const text = markdown.slice(range.from, range.to);
	const from = range.to - text.trimStart().length;
	const to = range.from + text.trimEnd().length;
	if (from >= to) return { from: range.from, to: range.from };
	const root = readTree(markdown);
	return {
		from: keepsSpaces(root, { from: range.from, to: from }) ? range.from : from,
		to: keepsSpaces(root, { from: to, to: range.to }) ? range.to : to,
	};
}

function marksIn(node: Nodes, range: Range): Range[] {
	const { from, to } = sourceOf(node);
	if (to <= range.from || range.to <= from) return [];
	const inner =
		"children" in node
			? node.children.flatMap((child) => marksIn(child, range))
			: [];
	return MARKS.has(node.type) ? [...inner, { from, to }] : inner;
}

function withMarks(root: Nodes, range: Range, limit: Range): Range {
	return marksIn(root, range)
		.filter(({ from, to }) => limit.from <= from && to <= limit.to)
		.reduce(
			(wide, mark) => ({
				from: Math.min(wide.from, mark.from),
				to: Math.max(wide.to, mark.to),
			}),
			range,
		);
}

export function isShownAs(
	markdown: string,
	{ from, to }: Range,
	selected: string,
): boolean {
	const touched = charactersShown(markdown).filter(
		(character) => from < character.to && character.from < to,
	);
	const text = touched.map(({ text }) => text).join("");
	return (
		touched.every((shown) => from <= shown.from && shown.to <= to) &&
		text === selected.replace(/\s/g, "")
	);
}

export function rangeOfShown(
	markdown: string,
	screen: { before: string; selected: string; after: string },
): Range | null {
	const lettersIn = (text: string) => text.replace(/\s/g, "");
	const start = lettersIn(screen.before).length;
	const end = start + lettersIn(screen.selected).length;
	const shown = charactersShown(markdown);
	const first = shown[start];
	const last = shown[end - 1];
	const isSameText =
		shown.map(({ text }) => text).join("") ===
		lettersIn(screen.before + screen.selected + screen.after);
	if (!isSameText || start === end || !first || !last) return null;

	const free = {
		from: shown[start - 1]?.to ?? 0,
		to: shown[end]?.from ?? markdown.length,
	};
	const root = readTree(markdown);
	const isCut =
		(/^\s/.test(screen.selected) &&
			keepsSpaces(root, { from: free.from, to: first.from })) ||
		(/\s$/.test(screen.selected) &&
			keepsSpaces(root, { from: last.to, to: free.to }));
	if (isCut) return null;

	return withMarks(root, { from: first.from, to: last.to }, free);
}

export function wholeMarksFinder(
	markdown: string,
): (range: Range) => Range | null {
	const root = readTree(markdown);
	const shown = charactersShown(markdown);
	return (range) => {
		const inside = shown.filter(
			({ from, to }) => range.from <= from && to <= range.to,
		);
		const [first, last] = [inside[0], inside.at(-1)];
		return first && last
			? withMarks(root, { from: first.from, to: last.to }, range)
			: null;
	};
}

export type RangeFinder = (range: Range, mayShrink?: boolean) => Range | null;

let latest: { shown: string; wanted: string; find: RangeFinder }[] = [];

export function rangeFinder(shown: string, wanted: string): RangeFinder {
	if (shown === wanted) return (range) => range;
	const known = latest.find(
		(finder) => finder.shown === shown && finder.wanted === wanted,
	);
	const finder = known ?? { shown, wanted, find: newFinder(shown, wanted) };
	latest = [finder, ...latest.filter((other) => other !== finder)].slice(0, 2);
	return finder.find;
}

function newFinder(shown: string, wanted: string): RangeFinder {
	const drafts = {
		shown: writtenFrom(wanted, shown),
		wanted: writtenFrom(shown, wanted),
	};
	const isParsed = !drafts.shown && !drafts.wanted;
	const find = finderIn({
		shown: drafts.shown ?? parsed(shown),
		wanted: drafts.wanted ?? parsed(wanted),
	});
	let slow: RangeFinder | undefined = isParsed ? find : undefined;
	return (range, mayShrink) => {
		const match = find(range, mayShrink);
		if (match || slow === find) return match;
		slow ??= finderIn({ shown: parsed(shown), wanted: parsed(wanted) });
		return slow(range, mayShrink);
	};
}

function finderIn(drafts: { shown: Draft; wanted: Draft }): RangeFinder {
	const { text: shown } = drafts.shown;
	const { text: wanted } = drafts.wanted;
	const aligned = new Map<Nodes, boolean>();
	const known = new Map<Nodes, Pair[]>();

	const stepsTo = (offset: number, edge: "from" | "to"): Step[] => {
		const { placeOf } = drafts.shown;
		const steps: Step[] = [];
		let node: Nodes | undefined = drafts.shown.root;
		let twin: Nodes | undefined = drafts.wanted.root;
		while (isContainer(node) && isContainer(twin)) {
			const isKnown: boolean = aligned.get(node) ?? isAligned(node, twin);
			aligned.set(node, isKnown);
			const children: Nodes[] = node.children;
			const index =
				edge === "from"
					? children.findLastIndex((child) => placeOf(child).from <= offset)
					: children.findIndex((child) => placeOf(child).to >= offset);
			if (!isKnown || index === -1) break;
			steps.push({ shown: node, wanted: twin, index });
			node = node.children[index];
			twin = twin.children[index];
		}
		return steps;
	};

	const pairsAt = (steps: readonly Step[]): Pair[] => {
		const last = steps.at(-1);
		const node = last?.shown.children[last.index];
		if (!node) return [];
		const saved = known.get(node);
		if (saved) return saved;
		const one = contextAround(drafts.shown, "shown", steps, steps).block();
		const other = contextAround(drafts.wanted, "wanted", steps, steps).block();
		const pairs = one && other ? pairsBetween(one, other) : [];
		known.set(node, pairs);
		return pairs;
	};

	const pairsAround = (offset: number, steps: readonly Step[]): Pair[] => {
		const pairs = steps.flatMap(({ shown, wanted, index }) =>
			[index - 1, index + 1, index].flatMap((at) => {
				const child = shown.children[at];
				const twin = wanted.children[at];
				return child && twin
					? [
							{
								from: drafts.shown.placeOf(child),
								to: drafts.wanted.placeOf(twin),
							},
						]
					: [];
			}),
		);
		const otherSteps = [stepsTo(offset, "from"), stepsTo(offset, "to")];
		return [...pairs, ...otherSteps.flatMap(pairsAt), ...pairsAt(steps)];
	};

	const find = ({ from, to }: Range): Range | null => {
		const before = stepsTo(from, "from");
		const after = stepsTo(to, "to");
		const context = contextAround(drafts.shown, "shown", before, after);
		const twin = contextAround(drafts.wanted, "wanted", before, after);
		const isSame = (match: Range) =>
			STAND_INS.some((standIn) => {
				const one = context.replace({ from, to }, standIn);
				const other = twin.replace(match, standIn);
				if (one === null || other === null) return false;
				return drafts.shown.isOnlyBlocks
					? isSameContext(other, one)
					: isSameContext(one, other);
			});
		const starts = offsetsOf(
			from,
			pairsAround(from, before),
			shown,
			wanted,
			"from",
		);
		const ends = offsetsOf(to, pairsAround(to, after), shown, wanted, "to");
		for (const start of starts)
			for (const end of from === to ? [start] : ends)
				if (
					start <= end &&
					(from === to || start < end) &&
					isSame({ from: start, to: end })
				)
					return { from: start, to: end };
		return null;
	};

	return (range, mayShrink = false) => {
		const match = find(range);
		const text = shown.slice(range.from, range.to);
		const words = text.trim();
		if (match || !words || words === text) return match;
		const from = range.from + text.indexOf(words);
		const to = from + words.length;
		const isMeant =
			!mayShrink &&
			[
				{ from: range.from, to: from },
				{ from: to, to: range.to },
			].some((spaces) => keepsSpaces(readTree(shown), spaces));
		return isMeant ? null : find({ from, to });
	};
}
