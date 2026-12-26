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
import { charactersIn, textOf } from "./visible-text";

type Block = Range & { kind: string; start: number };
type Shown = Range & {
	text: string;
	marks: string;
	kind: string;
	isObject: boolean;
};
type Reading = { root: Readonly<Root>; blocks: Block[]; shown: Shown[] };
type Splice = {
	markdown: string;
	edits: Edit[];
	split: number;
};

const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;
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
			blocks.push({ ...range, kind, start: rangeOf(first).from });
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
	return { root, blocks, shown };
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
		after("x ", text.replace(/\n[ \t>]+/g, "\n")),
	];
	const code = [{ text: text.replace(/\s/g, ""), marks: "" }];
	return isInCode ? [...readings, code] : readings;
}

function isSound(
	old: Reading,
	now: readonly Shown[],
	range: Range,
	text: string,
	isInText: boolean,
	readings: ReturnType<typeof readingsOf>,
): boolean {
	const before = old.shown.filter(({ to }) => to <= range.from);
	const after = old.shown.filter(({ from }) => from >= range.to);
	const start = now.length - after.length;
	if (start < before.length) return false;

	const isInOneBlock =
		!text.includes("\n") &&
		old.blocks.some(({ start, to }) => start <= range.from && range.to <= to);
	const joined = old.blocks.find(
		({ from, to }) => from <= range.to && range.to <= to,
	);
	const typeOf = (kind: string) => kind.slice(kind.lastIndexOf("/"));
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
					if (
						isSound(old, read(written).shown, range, text, isInText, readings)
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

function isApart(markdown: string, one?: Range, other?: Range): boolean {
	return (
		!one ||
		!other ||
		(BLANK_LINE_AT_END.test(markdown.slice(one.to, other.from)) &&
			!/\s/.test(markdown[other.from] ?? ""))
	);
}

function splice(
	markdown: string,
	ranges: readonly Range[],
	text: string,
	isVerbatim: boolean,
): Splice | null {
	const root = bodyOf(readTree(markdown), markdown);
	const blocks = root.children
		.flatMap((node) => (node.type === "list" ? node.children : node))
		.map((node) => {
			const { from, to } = rangeOf(node);
			return { from: markdown.lastIndexOf("\n", from - 1) + 1, to };
		});
	const definitions = definitionsIn(root, markdown);
	const edits: Edit[] = [];
	let split = 0;
	let written = markdown;
	let pending = [...ranges];
	for (let range = pending.pop(); range; range = pending.pop()) {
		const first = blocks.findLastIndex(({ from }) => from <= range.from);
		const end = blocks.findIndex(({ to }) => to >= range.to);
		const last = end === -1 ? blocks.length - 1 : end;
		const [start, stop] = [blocks[first], blocks[last]];
		const isWide =
			!start ||
			!stop ||
			[written.slice(range.from, range.to), text].some((part) =>
				DEFINITION.test(part),
			) ||
			definitions.some(({ from, to }) => from < stop.to && start.from < to);

		const from = isWide
			? 0
			: isApart(written, blocks[first - 1], start)
				? start.from
				: (blocks[first - 1]?.from ?? 0);
		const next = blocks[last + 1];
		const to = isWide
			? written.length
			: isApart(written, stop, next)
				? end === -1
					? written.length
					: stop.to
				: (next?.to ?? written.length);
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
		const joined = { from: start.from, to: stop.to + delta };
		blocks.splice(first, last - first + 1, joined);
		for (const block of blocks.slice(first + 1)) {
			block.from += delta;
			block.to += delta;
		}
	}
	return { markdown: written, edits, split };
}

export function spliceMarkdown(
	markdown: string,
	range: Range,
	text: string,
	{ isVerbatim = false } = {},
): Splice | null {
	return splice(markdown, [range], text, isVerbatim);
}

export function spliceOut(
	markdown: string,
	ranges: readonly Range[],
): Splice | null {
	const apart: Range[] = [];
	for (const { from, to } of ranges) {
		const last = apart.at(-1);
		if (last && from <= last.to) last.to = Math.max(last.to, to);
		else apart.push({ from, to });
	}
	return splice(markdown, apart, "", true);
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
