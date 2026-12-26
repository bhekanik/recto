import type { Nodes } from "mdast";

import { normalizeMarkdown } from "./normalize";
import { parseMarkdown, readTree } from "./parse";

type Range = { from: number; to: number };
type Pair = { from: Range; to: Range };

const TOKEN = /&(?:#x?[\da-f]+|[a-z][a-z\d]*);|[\s\S]/giu;
const STAND_INS = ["x", " x "];
const INTERCHANGEABLE_MARK = /\\?[*_+-]/g;

function sourceOf(node: Nodes): Range {
	return {
		from: node.position?.start.offset ?? 0,
		to: node.position?.end.offset ?? 0,
	};
}

function charactersOf(value: string, source: string, start: number): Range[] {
	const places: Range[] = [];
	let at = 0;
	let escaped: number | null = null;
	for (const { index, 0: token } of source.matchAll(TOKEN)) {
		if (at >= value.length) break;
		const isSame = value.startsWith(token, at);
		if (!isSame && token.length <= 2) {
			escaped = token === "\\" ? start + index : null;
			continue;
		}
		const shown = isSame
			? token
			: String.fromCodePoint(value.codePointAt(at) ?? 0);
		for (let unit = 0; unit < shown.length; unit++) {
			const from = start + index;
			places.push(
				isSame
					? { from: escaped ?? from + unit, to: from + unit + 1 }
					: { from, to: from + token.length },
			);
		}
		at += shown.length;
		escaped = null;
	}
	return places;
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

export function rangeFinder(
	shown: string,
	wanted: string,
): (range: Range) => Range | null {
	if (shown === wanted) return (range) => range;
	const blocks = readTree(shown).children;
	const wantedBlocks = parseMarkdown(wanted).children;
	const isAligned =
		blocks.length === wantedBlocks.length &&
		blocks.every(({ type }, index) => type === wantedBlocks[index]?.type);

	const pairsIn = (node: Nodes, twin: Nodes, pairs: Pair[]): Pair[] => {
		const from = sourceOf(node);
		const to = sourceOf(twin);
		pairs.push({ from, to });
		const source = shown.slice(from.from, from.to);
		const twinSource = wanted.slice(to.from, to.to);
		if (source === twinSource) return pairs;
		if ("children" in node && "children" in twin) {
			if (node.children.length === twin.children.length)
				node.children.forEach((child, index) => {
					const other = twin.children[index];
					if (other?.type === child.type) pairsIn(child, other, pairs);
				});
		} else if ("value" in node && "value" in twin) {
			const characters = charactersOf(node.value, source, from.from);
			const others = charactersOf(twin.value, twinSource, to.from);
			if (node.value === twin.value && characters.length === others.length)
				characters.forEach((character, index) => {
					const other = others[index];
					if (other) pairs.push({ from: character, to: other });
				});
		}
		return pairs;
	};

	const find = ({ from, to }: Range): Range | null => {
		const first = blocks.findLastIndex((block) => sourceOf(block).from <= from);
		const next = blocks.findIndex((block) => sourceOf(block).to >= to);
		const last = next === -1 ? blocks.length : next + 1;
		const isWhole = !isAligned || first <= 0;
		const touched = blocks.slice(Math.max(0, first), last);
		const twins = wantedBlocks.slice(Math.max(0, first), last);
		const pairs = isAligned
			? touched.flatMap((block, index) => {
					const twin = twins[index];
					return twin ? pairsIn(block, twin, []) : [];
				})
			: [];

		const contextOf = (text: string, around: readonly Nodes[]) => {
			const head = around[0];
			const tail = around.at(-1);
			const start =
				head && !isWhole
					? text.lastIndexOf("\n", sourceOf(head).from - 1) + 1
					: 0;
			const end =
				tail && isAligned && last < blocks.length
					? sourceOf(tail).to
					: text.length;
			const lead = start === 0 ? "" : "x\n\n";
			return (range: Range, standIn: string) =>
				normalizeMarkdown(
					lead +
						text.slice(start, range.from) +
						standIn +
						text.slice(range.to, Math.max(end, range.to)),
				).replace(INTERCHANGEABLE_MARK, "*");
		};
		const replace = contextOf(shown, touched);
		const replaceTwin = contextOf(wanted, twins);
		const replaced = STAND_INS.map((standIn) => replace({ from, to }, standIn));
		const isSame = (match: Range) =>
			STAND_INS.some(
				(standIn, index) => replaceTwin(match, standIn) === replaced[index],
			);
		const starts = offsetsOf(from, pairs, shown, wanted, "from");
		const ends = offsetsOf(to, pairs, shown, wanted, "to");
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

	return (range) => {
		const match = find(range);
		const text = shown.slice(range.from, range.to);
		const words = text.trim();
		if (match || !words || words === text) return match;
		const from = range.from + text.indexOf(words);
		return find({ from, to: from + words.length });
	};
}
