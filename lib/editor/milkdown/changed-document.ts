import type { Node, Schema } from "@milkdown/prose/model";
import {
	type MarkdownSource,
	type Parser,
	ParserState,
	type RemarkParser,
	type SerializedDocument,
	SerializerState,
} from "@milkdown/transformer";

import { changedPassages, NEXT_BLOCK } from "@/lib/markdown/changed-passage";

type ReadDocument = {
	markdown: string;
	starts: readonly number[];
	ends: readonly number[];
	nodes: readonly Node[];
};

type Unit = readonly Node[];
type WrittenRun = { nodes: Unit; texts: readonly string[] };

const LISTS = new Set(["bullet_list", "ordered_list"]);
const BETWEEN_BLOCKS = "\n\n";

export function childrenOf(doc: Node): Node[] {
	return Array.from({ length: doc.childCount }, (_, index) => doc.child(index));
}

const isList = ({ type }: Node) => LISTS.has(type.name);
const isEmptyLine = ({ type, content }: Node) =>
	type.name === "paragraph" && content.size === 0;
const isSameUnit = (a: Unit, b: Unit) =>
	a.length === b.length && a.every((node, index) => node === b[index]);

export function documentOf(source: MarkdownSource): ReadDocument | null {
	const { blocks, doc, source: markdown } = source;
	if (!blocks || blocks.some((block) => block === null)) return null;
	return {
		markdown,
		starts: blocks.map((block) => block?.from ?? 0),
		ends: blocks.map((block) => block?.to ?? 0),
		nodes: blocks.length === 0 ? [] : childrenOf(doc),
	};
}

export function createChangeParser(
	schema: Schema,
	remark: RemarkParser,
	parse: Parser,
): (
	known: ReadDocument | null,
	markdown: string,
) => {
	doc: Node;
	read: ReadDocument | null;
} {
	const state = new ParserState(schema);
	const readWhole = (markdown: string) => {
		const { doc, blocks, detached } = state.run(remark, markdown).toResult();
		return documentOf({ source: markdown, doc, blocks, detached });
	};
	const readChange = (
		known: ReadDocument,
		markdown: string,
	): ReadDocument | null => {
		const shift = markdown.length - known.markdown.length;
		for (const passage of changedPassages(known, markdown)) {
			const { from, to, before, after, isLast } = passage;
			if (from === 0 && isLast) return null;
			const source = markdown.slice(from, to);
			const read = readWhole(isLast ? source : source + NEXT_BLOCK);
			if (!read) return null;
			const { starts, ends, nodes } = read;
			if (!isLast && starts.at(-1) !== source.length) continue;
			const size = isLast ? nodes.length : nodes.length - 1;
			return {
				markdown,
				starts: [
					...known.starts.slice(0, before),
					...starts.slice(0, size).map((at) => at + from),
					...known.starts.slice(after).map((at) => at + shift),
				],
				ends: [
					...known.ends.slice(0, before),
					...ends.slice(0, size).map((at) => at + from),
					...known.ends.slice(after).map((at) => at + shift),
				],
				nodes: [
					...known.nodes.slice(0, before),
					...nodes.slice(0, size),
					...known.nodes.slice(after),
				],
			};
		}
		return null;
	};
	return (known, markdown) => {
		const read = (known && readChange(known, markdown)) ?? readWhole(markdown);
		return read && read.nodes.length > 0
			? { doc: schema.topNodeType.create(null, read.nodes), read }
			: { doc: parse(markdown), read: null };
	};
}

export function createChangeSerializer(
	schema: Schema,
	remark: RemarkParser,
): (doc: Node) => SerializedDocument {
	const writeWhole = SerializerState.createSegmenter(schema, remark);
	const alone = new WeakMap<Node, string>();
	const runs = new WeakMap<Node, WrittenRun>();
	const emptyLine = schema.nodes.paragraph?.create();

	const known = (unit: Unit): readonly string[] | undefined => {
		const [first] = unit;
		if (!first) return [];
		if (unit.length === 1) {
			const text = alone.get(first);
			return text === undefined ? undefined : [text];
		}
		const run = runs.get(first);
		return run && isSameUnit(run.nodes, unit) ? run.texts : undefined;
	};

	const keep = (unit: Unit, texts: readonly string[]) => {
		const [first] = unit;
		const [text] = texts;
		if (!first || text === undefined) return;
		if (unit.length === 1) alone.set(first, text);
		else runs.set(first, { nodes: unit, texts });
	};

	const write = (units: readonly Unit[]): (readonly string[])[] | null => {
		const texts = units.map(known);
		const unwritten = units.filter((_, index) => !texts[index]);
		if (unwritten.length === 0) return texts.map((text) => text ?? []);
		if (!emptyLine) return null;
		const nodes = unwritten.flatMap((unit) => [...unit, emptyLine]);
		const doc = schema.topNodeType.create(null, [...nodes, emptyLine]);
		const { segments } = writeWhole(doc);
		if (segments?.nodes?.length !== nodes.length) return null;
		let at = 0;
		return units.map((unit, index) => {
			const before = texts[index];
			if (before) return before;
			const written = segments.texts.slice(at, at + unit.length);
			at += unit.length + 1;
			keep(unit, written);
			return written;
		});
	};

	return (doc) => {
		const nodes = childrenOf(doc);
		const last = nodes.at(-1);
		if (last && isEmptyLine(last)) nodes.pop();
		const units: Node[][] = [];
		for (const node of nodes) {
			const run = units.at(-1);
			const previous = run?.at(-1);
			if (run && previous && isList(previous) && !node.isTextblock)
				run.push(node);
			else units.push([node]);
		}
		const texts = write(units)?.flat();
		const keys = write(nodes.map((node) => [node]))?.flat();
		if (!texts || !keys) return writeWhole(doc);
		const body = texts.join(BETWEEN_BLOCKS);
		const full = body && !/[\r\n]$/.test(body) ? `${body}\n` : body;
		return {
			full,
			segments: {
				full,
				texts,
				keys,
				separators: texts.slice(1).map(() => BETWEEN_BLOCKS),
				nodes,
			},
		};
	};
}
