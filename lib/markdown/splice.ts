import type { Nodes, Root } from "mdast";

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
import { bodyOf } from "./frontmatter";
import { readTree } from "./parse";
import { charactersIn, readVisible, textOf } from "./visible-text";

type Block = Range & { kind: string; start: number; code: string | null };
type Unit = Range & {
	isList: boolean;
	endOfFirst: number;
	startOfLast: number;
};
type Shown = Range & {
	text: string;
	marks: string;
	kind: string;
	isObject: boolean;
};
type Reading = {
	markdown: string;
	root: Readonly<Root>;
	blocks: Block[];
	shown: Shown[];
};
type Splice = {
	markdown: string;
	edits: Edit[];
	split: number;
};

const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;
const BLANK_LINE = /\n[ \t]*\r?\n/;
const BLANK_LINE_AT_END = /\n[ \t]*\r?\n$/;
const TEXT_BLOCKS = new Set(["paragraph", "heading", "tableCell", "code"]);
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
	const root = bodyIn(markdown);
	const blocks: Block[] = [];
	const objects: Shown[] = [];
	const walk = (node: Nodes, outer: string) => {
		const range = rangeOf(node);
		const kind = `${outer}/${node.type}${"depth" in node ? node.depth : ""}${
			"ordered" in node ? node.ordered : ""
		}${"checked" in node ? node.checked : ""}`;
		const [first = node] = "children" in node ? node.children : [];
		if (TEXT_BLOCKS.has(node.type))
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
				isObject: true,
			});
		if ("children" in node)
			for (const child of node.children) walk(child, kind);
	};
	walk(root, "");
	let next = 0;
	const characters = charactersIn(markdown, markdown, root).map((shown) => {
		while ((blocks[next]?.to ?? markdown.length) <= shown.from) next++;
		return { ...shown, kind: blocks[next]?.kind ?? "", isObject: false };
	});
	const shown = [...characters, ...objects];
	if (objects.length) shown.sort((one, other) => one.from - other.from);
	return { markdown, root, blocks, shown };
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

function spliceIn(
	markdown: string,
	definitions: string,
	selected: Range,
	text: string,
	isVerbatim: boolean,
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
	const readings = readingsOf(text, definitions, isInCode);
	const canEncode = text && isInText && !isVerbatim;
	const inserts = [text, ...(canEncode ? encodedEnds(text) : [])];
	const isExact = range.from === selected.from && range.to === selected.to;
	if (isVerbatim && !isExact) return null;
	const tried = new Set<string>();
	const levels = isInText ? shared : 0;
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
					if (isSound(old, read(written), range, text, isInText, readings))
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

function definitionsIn(root: Readonly<Root>, markdown: string) {
	const definitions: (Range & { label: string; source: string })[] = [];
	const walk = (node: Nodes) => {
		if (node.type === "definition" || node.type === "footnoteDefinition") {
			const label = node.label ?? node.identifier;
			const source =
				node.type === "definition"
					? markdown.slice(rangeOf(node).from, rangeOf(node).to)
					: `[^${label}]: x`;
			definitions.push({ ...rangeOf(node), label, source });
		}
		if ("children" in node && !TEXT_BLOCKS.has(node.type))
			for (const child of node.children) walk(child);
	};
	walk(root);
	return definitions;
}

function labelled(text: string): string {
	return text.toLowerCase().replace(/\s+/g, " ");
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
	const units = root.children.flatMap((node): Unit[] => {
		const place = placeOf(node);
		const isList = node.type === "list" || node.type === "footnoteDefinition";
		const items = node.type === "list" ? node.children.map(placeOf) : [place];
		const isTight = !BLANK_LINE.test(markdown.slice(place.from, place.to));
		return (isTight ? items : [place]).map((unit) => ({
			...unit,
			isList,
			endOfFirst: isTight ? unit.to : (items[0] ?? unit).to,
			startOfLast: isTight ? unit.from : (items.at(-1) ?? unit).from,
		}));
	});
	const last = units.at(-1);
	if (last) last.to = markdown.length;
	return units;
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
		const first = units.findLastIndex(({ from }) => from <= range.from);
		const last = units.findIndex(({ to }) => to >= range.to);
		const [start, stop] = [units[first], units[last]];
		const isWide =
			!start ||
			!stop ||
			[written.slice(range.from, range.to), text].some((part) =>
				DEFINITION.test(part),
			) ||
			definitions.some(({ from, to }) => from < stop.to && start.from < to);

		const [previous, next] = [units[first - 1], units[last + 1]];
		const isLed =
			previous &&
			start &&
			(previous.isList || !isApart(written, previous, start));
		const isFollowed =
			next && stop && (next.isList || !isApart(written, stop, next));
		const from = isWide ? 0 : isLed ? previous.startOfLast : start.from;
		const to = isWide ? written.length : isFollowed ? next.endOfFirst : stop.to;
		const slice = written.slice(from, to);
		const known = labelled(slice + text);
		const sources = definitions
			.filter(({ label }) => known.includes(`${labelled(label)}]`))
			.map(({ source }) => source)
			.join("\n\n");
		const lead = from === 0 ? "" : "x\n\n";
		const tail = `\n\nx${isWide ? "" : `\n\n${sources}`}`;
		const shift = from - lead.length;
		const spliced = spliceIn(
			lead + slice + tail,
			sources,
			{ from: range.from - shift, to: range.to - shift },
			text,
			isVerbatim,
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
		if (isWide) {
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
			unit.endOfFirst += delta;
			unit.startOfLast += delta;
		}
		const joined = { from: start.from, to: stop.to + delta };
		const isLeft = written.slice(joined.from, joined.to).trim() !== "";
		const touched = {
			...joined,
			isList: true,
			endOfFirst: joined.to,
			startOfLast: joined.from,
		};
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
	return checked(markdown, splice(markdown, [range], text, isVerbatim));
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

function balanced(markdown: string, selected: Range, split = 0) {
	const root = bodyOf(readTree(markdown), markdown);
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
	return balanced(markdown, selected).text;
}

export function wordingIn(
	markdown: string,
	passage: Range,
	split: number,
): string {
	const { text, before, after } = balanced(markdown, passage, split);
	return " ".repeat(before) + text + " ".repeat(after);
}

/** `text`, a wording of `passage`, as a reader sees it there. */
export function shownWording(
	markdown: string,
	passage: Range,
	text: string,
): string {
	const root = bodyOf(readTree(markdown), markdown);
	if (marksCutBy(root, markdown, passage).isInCode) return text;
	const isOnShow = markdown.slice(passage.from, passage.to) === text;
	const wording = isOnShow ? passageIn(markdown, passage) : text;
	const isLineStart = /(?:^|\n)$/.test(markdown.slice(0, passage.from));
	const lead = isLineStart ? "" : "x ";
	const shown = readVisible(lead + wording, markdown).text.slice(lead.length);
	return shown.trim() || text;
}
