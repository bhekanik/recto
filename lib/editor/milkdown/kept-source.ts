import {
	documentSerializerCtx,
	type MarkdownSourceState,
	parserCtx,
	remarkCtx,
	schemaCtx,
} from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import type { Node } from "@milkdown/prose/model";
import {
	type MarkdownSource,
	preserveSource,
	type SerializedDocument,
	type SerializedSegments,
	type SourceBlock,
} from "@milkdown/transformer";

import {
	childrenOf,
	createChangeParser,
	createChangeSerializer,
	documentOf,
} from "./changed-document";

type Definition = { text: string; blocksBefore: number };
type KnownSources = {
	revision: number;
	get: (node: Node) => MarkdownSource | undefined;
};
type Written = {
	current: MarkdownSource | null;
	previous: MarkdownSource | null;
	revision: number;
	output: string;
};
type Splittable = { segments: SerializedSegments; nodes: readonly Node[] };
type Read = ReturnType<typeof documentOf>;

function splittable({ segments }: SerializedDocument): Splittable | null {
	return segments?.nodes ? { segments, nodes: segments.nodes } : null;
}

function unusedDefinitions({
	source,
	blocks,
	detached,
}: MarkdownSource): Definition[] {
	const used = new Set(blocks?.flatMap((block) => block?.requires ?? []));
	return detached
		.filter(({ id }) => !used.has(id))
		.map(({ from, to }) => ({
			text: source.slice(from, to),
			blocksBefore:
				blocks?.filter((block) => block && block.to <= from).length ?? 0,
		}));
}

function sourcesOf(
	doc: Node,
	{ current, previous }: MarkdownSourceState,
	known: KnownSources,
): MarkdownSource[] {
	const named = [current, previous, ...childrenOf(doc).map(known.get)];
	return [...new Set(named.filter((source) => source != null))];
}

function silentBlocks(doc: Node, written: Splittable | null): Node[] {
	if (!written) return [];
	const writers = new Set(written.nodes);
	return childrenOf(doc).filter((node) => !writers.has(node));
}

function hasEach(given: readonly Node[], wanted: readonly Node[]): boolean {
	const left = [...given];
	return wanted.every((node) => {
		const at = left.findIndex((other) => other.eq(node));
		if (at >= 0) left.splice(at, 1);
		return at >= 0;
	});
}

function sharedCount(a: readonly string[], b: readonly string[]): number {
	const counts = new Map<string, number>();
	for (const text of a) counts.set(text, (counts.get(text) ?? 0) + 1);
	return b.filter((text) => {
		const count = counts.get(text) ?? 0;
		if (count > 0) counts.set(text, count - 1);
		return count > 0;
	}).length;
}

function closest(
	doc: Node,
	sources: readonly MarkdownSource[],
	known: KnownSources,
): MarkdownSource | undefined {
	const [first, ...others] = sources;
	if (!first || others.length === 0) return first;
	const counts = new Map<MarkdownSource, number>();
	for (const node of childrenOf(doc)) {
		const source = known.get(node);
		if (source) counts.set(source, (counts.get(source) ?? 0) + 1);
	}
	return others.reduce(
		(best, source) =>
			(counts.get(source) ?? 0) > (counts.get(best) ?? 0) ? source : best,
		first,
	);
}

function placesOf(
	{ doc, blocks }: MarkdownSource,
	nodes: readonly Node[],
): (SourceBlock | null)[] | null {
	if (!blocks) return null;
	const children = childrenOf(doc);
	const indexOf = new Map(children.map((node, index) => [node, index]));
	const places = nodes.map((node) => blocks[indexOf.get(node) ?? -1]);
	const writers = new Set(nodes);
	const lastWriter = children.findLastIndex((node) => writers.has(node));
	const isTextLost = children
		.slice(0, Math.max(0, lastWriter))
		.some((node, index) => !writers.has(node) && blocks[index]);
	const known = places.filter((place) => place !== undefined);
	return isTextLost || known.length < places.length ? null : known;
}

const serializers = new WeakMap<Ctx, (doc: Node) => SerializedDocument>();

type CachedBlocks = {
	doc: Node;
	body: string;
	blocks: SourceBlock[];
};

const cachedBlocks = new WeakMap<Ctx, CachedBlocks>();

export function changeSerializerFor(
	ctx: Ctx,
): ((doc: Node) => SerializedDocument) | undefined {
	return serializers.get(ctx);
}

export function cachedBlocksFor(
	ctx: Ctx,
	doc: Node,
	body: string,
): SourceBlock[] | null {
	const entry = cachedBlocks.get(ctx);
	if (!entry || entry.doc !== doc || entry.body !== body) return null;
	return entry.blocks;
}

export function keepSourceOfEditedDocuments(ctx: Ctx): void {
	const schema = ctx.get(schemaCtx);
	const remark = ctx.get(remarkCtx);
	const known = ctx.get<KnownSources, "parsedSources">("parsedSources");
	const write = createChangeSerializer(schema, remark);
	serializers.set(ctx, write);
	const read = createChangeParser(schema, remark, ctx.get(parserCtx));
	const loaded = new WeakMap<MarkdownSource, SerializedDocument>();
	const results = new WeakMap<Node, Written>();
	let lastKept: { source: MarkdownSource; read: Read } | null = null;
	let lastRewritten: Read = null;

	const writeLoaded = (source: MarkdownSource): SerializedDocument => {
		const written = loaded.get(source) ?? write(source.doc);
		loaded.set(source, written);
		return written;
	};

	const readKept = (source: MarkdownSource, markdown: string): Node => {
		const base =
			lastKept?.source === source && lastKept.read
				? lastKept.read
				: documentOf(source);
		const result = read(base, markdown);
		lastKept = { source, read: result.read };
		return result.doc;
	};

	const readRewritten = (markdown: string): Node => {
		const result = read(lastRewritten, markdown);
		lastRewritten = result.read;
		return result.doc;
	};

	const keepBlocks = (
		source: MarkdownSource,
		base: Splittable,
		current: SerializedSegments,
	): string | null => {
		const places = placesOf(source, base.nodes);
		if (!places) return null;
		const indexes = new Map(base.nodes.map((node, index) => [node, index]));
		return preserveSource({
			source: source.source,
			blocks: places,
			detached: source.detached,
			tail: Math.max(
				source.blocks?.findLast((block) => block !== null)?.to ?? 0,
				source.detached.at(-1)?.to ?? 0,
			),
			keys: base.segments.keys,
			current,
			sameBlock: (index) => {
				const node = current.nodes?.[index];
				return node && indexes.get(node);
			},
			verify: (markdown, reused, isRewritten) => {
				try {
					const doc = readKept(source, markdown);
					if (!isRewritten && doc.childCount === reused.length)
						return reused.every((index, at) => {
							const node = index === null ? null : base.nodes[index];
							return !node || doc.child(at).eq(node);
						});
					return write(doc).full === write(readRewritten(current.full)).full;
				} catch {
					return false;
				}
			},
		});
	};

	const serialize = (doc: Node, sources: MarkdownSourceState): string => {
		const candidates = sourcesOf(doc, sources, known);
		const untouched = candidates.find((source) => source.doc === doc);
		if (untouched) return untouched.source;
		const written = write(doc);
		if (candidates.length === 0) return written.full;

		const current = splittable(written);
		const same = candidates.filter((source) => {
			const base = writeLoaded(source);
			return (
				base.full === written.full &&
				hasEach(
					silentBlocks(doc, current),
					silentBlocks(source.doc, splittable(base)),
				)
			);
		});
		const twin = closest(doc, same, known);
		if (twin) return twin.source;
		if (!current) return written.full;

		const ranked = candidates
			.map((source) => {
				const base = splittable(writeLoaded(source));
				const shared = base
					? sharedCount(base.segments.keys, current.segments.keys)
					: 0;
				return { source, base, shared };
			})
			.sort((a, b) => b.shared - a.shared);
		for (const { source, base, shared } of ranked) {
			if (!base || shared === 0) continue;
			const kept = keepBlocks(source, base, current.segments);
			if (kept !== null) {
				const read = lastKept?.read;
				if (
					read &&
					read.markdown === kept &&
					read.starts.length === read.ends.length &&
					read.starts.length === current.nodes.length
				) {
					cachedBlocks.set(ctx, {
						doc,
						body: kept,
						blocks: read.starts.map((from, index) => ({
							from,
							to: read.ends[index] ?? from,
							requires: [],
						})),
					});
				}
				return kept;
			}
		}
		return written.full;
	};

	ctx.set(documentSerializerCtx, (doc, sources) => {
		if (!sources) return write(doc).full;
		const { current, previous } = sources;
		const { revision } = known;
		const last = results.get(doc);
		if (
			last?.current === current &&
			last.previous === previous &&
			last.revision === revision
		)
			return last.output;
		const markdown = serialize(doc, sources);
		const isComplete =
			!current || markdown === current.source || !markdown.trim();
		const output = isComplete
			? markdown
			: withHiddenText(markdown, current, () => write(doc));
		results.set(doc, { current, previous, revision, output });
		return output;
	});
}

export function withHiddenText(
	markdown: string,
	kept: MarkdownSource,
	split: () => SerializedDocument,
): string {
	const eol = kept.source.includes("\r\n") ? "\r\n" : "\n";
	const definitions = unusedDefinitions(kept);
	if (eol === "\n" && definitions.length === 0) return markdown;

	const { full, segments } = split();
	if (!segments || markdown !== full) return markdown;
	const { texts, separators } = segments;
	const last = texts.length;
	const pieces = Array.from({ length: last + 1 }, (_, index) => {
		const here = definitions
			.filter(({ blocksBefore }) => Math.min(blocksBefore, last) === index)
			.map(({ text }) => text);
		return here.join(`${eol}${eol}`);
	});
	const body = texts.reduce((written, text, index) => {
		const between = pieces[index];
		const separator = index === 0 ? "" : (separators[index - 1] ?? "\n\n");
		if (!between) return written + separator + text;
		return `${written}${index === 0 ? "" : "\n\n"}${between}\n\n${text}`;
	}, "");
	const tail = pieces[last] ? `\n\n${pieces[last]}\n` : "\n";
	return (body + tail).replace(/\r?\n/g, eol);
}
