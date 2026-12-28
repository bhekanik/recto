import {
	type Editor,
	editorViewCtx,
	markdownSourceKey,
	remarkCtx,
	schemaCtx,
	serializerCtx,
} from "@milkdown/core";
import { Fragment, type Node as PMNode, Slice } from "@milkdown/prose/model";
import { TextSelection } from "@milkdown/prose/state";
import {
	type MarkdownSource,
	ParserState,
	type SerializedDocument,
	type SourceBlock,
} from "@milkdown/transformer";

import { BRIDGE_META } from "@/lib/bridge/protocol";
import { applyEdits, carryEdits } from "@/lib/editor/carry-edits";
import { sentinelsFor } from "@/lib/editor/markdown-caret";
import { changedPassages, NEXT_BLOCK } from "@/lib/markdown/changed-passage";
import { readTree } from "@/lib/markdown/parse";
import { childrenOf, createChangeSerializer } from "./changed-document";
import { changeSerializerFor } from "./kept-source";

type ParsedSourcesLike = {
	record: (source: MarkdownSource) => void;
};

type AlignedBlocks = {
	starts: number[];
	blocks: SourceBlock[];
	trailingEmpty: boolean;
	exactSource: boolean;
};

const canonicalSerializers = new WeakMap<
	Editor,
	(doc: PMNode) => SerializedDocument
>();

function canonicalSerializerFor(
	editor: Editor,
): (doc: PMNode) => SerializedDocument {
	const shared = changeSerializerFor(editor.ctx);
	if (shared) return shared;
	let write = canonicalSerializers.get(editor);
	if (!write) {
		write = createChangeSerializer(
			editor.ctx.get(schemaCtx),
			editor.ctx.get(remarkCtx),
		);
		canonicalSerializers.set(editor, write);
	}
	return write;
}

const MAX_LOCAL_OVERLAP_CHARS = 16_384;
const NON_BLOCK_MDAST = new Set([
	"definition",
	"footnoteDefinition",
	"yaml",
	"toml",
]);

function unchangedRatio(a: string, b: string): number {
	const maxLen = Math.max(a.length, b.length);
	if (maxLen === 0) return 1;
	const minLen = Math.min(a.length, b.length);
	let prefix = 0;
	while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
		prefix++;
	}
	const remaining = minLen - prefix;
	let suffix = 0;
	while (
		suffix < remaining &&
		a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)
	) {
		suffix++;
	}
	return (prefix + suffix) / maxLen;
}
function isEmptyLine(node: PMNode | null | undefined): boolean {
	return (
		node !== null &&
		node !== undefined &&
		node.type.name === "paragraph" &&
		node.content.size === 0
	);
}

function nodesMatchIgnoringHeadingId(a: PMNode, b: PMNode): boolean {
	if (a === b || a.eq(b)) return true;
	if (a.type !== b.type || a.childCount !== b.childCount) return false;
	if (a.type.name === "heading") {
		if (a.attrs.level !== b.attrs.level) return false;
		return a.content.eq(b.content);
	}
	return false;
}

function alignBlocks(
	oldDoc: PMNode,
	oldBody: string,
	currentSource: MarkdownSource | null,
	preserveCaretBlock: boolean,
): AlignedBlocks | null {
	if (
		currentSource &&
		currentSource.doc === oldDoc &&
		currentSource.source === oldBody &&
		currentSource.blocks &&
		currentSource.detached.length === 0 &&
		currentSource.blocks.length === oldDoc.childCount
	) {
		const raw = currentSource.blocks;
		const trailingEmpty =
			raw.length > 0 &&
			raw[raw.length - 1] === null &&
			isEmptyLine(oldDoc.lastChild);
		if (!preserveCaretBlock && trailingEmpty) return null;
		const active = trailingEmpty ? raw.slice(0, -1) : raw;
		if (active.length > 0 && active.every((block) => block !== null)) {
			const blocks = active as SourceBlock[];
			return {
				starts: blocks.map((block) => block.from),
				blocks,
				trailingEmpty,
				exactSource: true,
			};
		}
	}

	const root = readTree(oldBody);
	const children = root.children;
	if (children.length === 0) return null;
	if (children.some((child) => NON_BLOCK_MDAST.has(child.type))) return null;

	const trailingEmpty =
		oldDoc.childCount === children.length + 1 && isEmptyLine(oldDoc.lastChild);
	if (!preserveCaretBlock && trailingEmpty) return null;
	if (oldDoc.childCount !== children.length && !trailingEmpty) return null;

	const starts: number[] = [];
	const blocks: SourceBlock[] = [];
	for (const child of children) {
		const from = child.position?.start.offset;
		const to = child.position?.end.offset;
		if (from === undefined || to === undefined) return null;
		starts.push(from);
		blocks.push({ from, to, requires: [] });
	}
	return { starts, blocks, trailingEmpty, exactSource: false };
}

function childOffsetsOf(doc: PMNode): number[] {
	const offsets = new Array<number>(doc.childCount + 1);
	let pos = 0;
	for (let i = 0; i < doc.childCount; i++) {
		offsets[i] = pos;
		pos += doc.child(i).nodeSize;
	}
	offsets[doc.childCount] = pos;
	return offsets;
}

function findSentinelPos(
	doc: PMNode,
	from: number,
	to: number,
	sentinel: string,
): number {
	let at = -1;
	doc.nodesBetween(from, to, (node, pos) => {
		if (at >= 0) return false;
		const index = node.text?.indexOf(sentinel) ?? -1;
		if (index >= 0) {
			at = pos + index;
			return false;
		}
		return true;
	});
	return at;
}

function isCarriedSlice(
	written: string,
	target: string,
	marked: string,
	sentinel: string,
): boolean {
	if (written === target) return true;
	const [without, open] = ["", "<br />\n\n"].map((line) =>
		marked.replace(`\n\n${sentinel}\n\n`, `\n\n${line}`),
	);
	return without === target && open === written;
}

function tryApplyBody(
	editor: Editor,
	oldBody: string,
	nextBody: string,
	aligned: AlignedBlocks,
	currentSource: MarkdownSource | null,
	opts: { programmatic: boolean; preserveCaretBlock: boolean },
): boolean {
	const { ctx } = editor;
	const view = ctx.get(editorViewCtx);
	const schema = ctx.get(schemaCtx);
	const remark = ctx.get(remarkCtx);
	const knownSources = ctx.get<ParsedSourcesLike, "parsedSources">(
		"parsedSources",
	);
	const oldDoc = view.state.doc;
	const { starts, blocks, trailingEmpty, exactSource } = aligned;
	const offsets = childOffsetsOf(oldDoc);
	const parserState = new ParserState(schema);
	const shift = nextBody.length - oldBody.length;
	const { selection } = view.state;

	const verifyBoundaryBlock = (index: number): boolean => {
		if (exactSource) return true;
		const child = oldDoc.child(index);
		if (
			currentSource &&
			index < currentSource.doc.childCount &&
			currentSource.doc.child(index) === child
		) {
			return true;
		}
		const block = blocks[index];
		if (!block) return false;
		const parsed = parserState
			.run(remark, oldBody.slice(block.from, block.to))
			.toResult();
		if (parsed.doc.childCount !== 1) return false;
		const parsedNode = parsed.doc.child(0);
		if (nodesMatchIgnoringHeadingId(parsedNode, child)) return true;
		if (opts.preserveCaretBlock) {
			const blockFrom = offsets[index] ?? 0;
			const blockTo = offsets[index + 1] ?? 0;
			if (selection.head >= blockFrom && selection.head <= blockTo) {
				return (
					parsedNode.type === child.type &&
					parsedNode.textContent.trim() === child.textContent.trim()
				);
			}
		}
		return false;
	};

	for (const passage of changedPassages(
		{ markdown: oldBody, starts },
		nextBody,
	)) {
		const { from, to, before, after, isLast } = passage;
		if (from === 0 && isLast) return false;
		if (starts.length > 8 && (after - before) * 2 > starts.length) return false;
		if (trailingEmpty && before === starts.length) return false;
		if (before > 0 && !verifyBoundaryBlock(before - 1)) continue;
		if (after < starts.length && !verifyBoundaryBlock(after)) continue;

		const source = nextBody.slice(from, to);
		const parsed = parserState
			.run(remark, isLast ? source : source + NEXT_BLOCK)
			.toResult();
		if (!parsed.blocks || parsed.detached.length > 0) return false;
		if (!isLast && parsed.blocks.at(-1)?.from !== source.length) continue;

		const size = isLast ? parsed.doc.childCount : parsed.doc.childCount - 1;
		const sliceBlocks = parsed.blocks.slice(0, size);
		if (sliceBlocks.some((block) => block === null)) return false;

		const newNodes = childrenOf(parsed.doc).slice(0, size);
		const replaceFrom = offsets[before] ?? 0;
		const replaceTo = offsets[after] ?? oldDoc.content.size;

		const overlapsSelection =
			replaceFrom < replaceTo
				? selection.to > replaceFrom && selection.from < replaceTo
				: selection.from === replaceFrom && selection.to === replaceFrom;

		const buildNextBlocks = (
			insertedBlocks: readonly SourceBlock[],
		): (SourceBlock | null)[] => {
			const next: (SourceBlock | null)[] = [
				...blocks.slice(0, before),
				...insertedBlocks.map((block) => ({
					from: block.from + from,
					to: block.to + from,
					requires: block.requires,
				})),
				...blocks.slice(after).map((block) => ({
					from: block.from + shift,
					to: block.to + shift,
					requires: block.requires,
				})),
			];
			if (trailingEmpty) next.push(null);
			return next;
		};

		if (!opts.preserveCaretBlock || !overlapsSelection) {
			const tr = view.state.tr.replace(
				replaceFrom,
				replaceTo,
				new Slice(Fragment.from(newNodes), 0, 0),
			);
			const nextBlocks = buildNextBlocks(sliceBlocks as SourceBlock[]);
			if (nextBlocks.length !== tr.doc.childCount) return false;
			const nextSource: MarkdownSource = {
				source: nextBody,
				doc: tr.doc,
				blocks: nextBlocks,
				detached: [],
			};
			knownSources.record(nextSource);
			tr.setMeta(markdownSourceKey, { source: nextSource });
			tr.setMeta(BRIDGE_META, true);
			if (opts.programmatic) tr.setMeta("addToHistory", false);
			view.dispatch(tr);
			return true;
		}

		const oldFrom = before === 0 ? 0 : (starts[before] ?? 0);
		const oldTo = isLast ? oldBody.length : (starts[after] ?? oldBody.length);
		if (
			to - from > MAX_LOCAL_OVERLAP_CHARS ||
			oldTo - oldFrom > MAX_LOCAL_OVERLAP_CHARS
		) {
			return false;
		}

		const oldSliceText = oldBody.slice(oldFrom, oldTo);
		const sentinelPair = sentinelsFor(oldSliceText + source);
		if (!sentinelPair) return false;
		const [sentinel] = sentinelPair;
		const serialize = ctx.get(serializerCtx);

		const oldSubNodes = childrenOf(oldDoc).slice(before, after);
		if (oldSubNodes.length === 0) return false;
		const oldSubDoc = schema.topNodeType.create(null, oldSubNodes);
		const localHead = selection.head - replaceFrom;
		if (localHead < 0 || localHead > oldSubDoc.content.size) return false;
		let markedSlice: string;
		try {
			const markedDoc = view.state.schema.topNodeType.create(
				null,
				oldSubDoc.content,
			);
			const subState = TextSelection.near(markedDoc.resolve(localHead));
			const inserted = markedDoc.replace(
				subState.head,
				subState.head,
				new Slice(Fragment.from(schema.text(sentinel)), 0, 0),
			);
			markedSlice = serialize(inserted);
		} catch {
			return false;
		}

		const edits = carryEdits(markedSlice, oldSliceText, source);
		const carriedSlice = applyEdits(markedSlice, edits);
		const markedParsed = parserState
			.run(remark, isLast ? carriedSlice : carriedSlice + NEXT_BLOCK)
			.toResult();
		if (!markedParsed.blocks || markedParsed.detached.length > 0) return false;
		if (!isLast && markedParsed.blocks.at(-1)?.from !== carriedSlice.length) {
			return false;
		}
		const markedSize = isLast
			? markedParsed.doc.childCount
			: markedParsed.doc.childCount - 1;
		const markedNodes = childrenOf(markedParsed.doc).slice(0, markedSize);
		const markedBlocks = markedParsed.blocks.slice(0, markedSize);
		if (markedBlocks.some((block) => block === null)) return false;

		const tr = view.state.tr.replace(
			replaceFrom,
			replaceTo,
			new Slice(Fragment.from(markedNodes), 0, 0),
		);
		const insertedEnd = tr.mapping.map(replaceTo, 1);
		const sentinelPos = findSentinelPos(
			tr.doc,
			replaceFrom,
			insertedEnd,
			sentinel,
		);
		if (sentinelPos < 0) return false;
		tr.delete(sentinelPos, sentinelPos + sentinel.length);
		tr.setSelection(TextSelection.create(tr.doc, sentinelPos));

		const finalEnd = tr.mapping.slice(1).map(insertedEnd, 1);
		const replacedNodes: PMNode[] = [];
		tr.doc.nodesBetween(replaceFrom, finalEnd, (node, _pos, parent) => {
			if (parent === tr.doc) {
				replacedNodes.push(node);
				return false;
			}
			return true;
		});
		const verifyDoc = schema.topNodeType.create(null, replacedNodes);
		const writtenClean = serialize(verifyDoc);
		const verifyMarked = verifyDoc.replace(
			sentinelPos - replaceFrom,
			sentinelPos - replaceFrom,
			new Slice(Fragment.from(schema.text(sentinel)), 0, 0),
		);
		const targetWithEnd = source.endsWith("\n") ? source : `${source}\n`;
		if (
			!isCarriedSlice(
				writtenClean,
				targetWithEnd,
				serialize(verifyMarked),
				sentinel,
			)
		) {
			return false;
		}

		const nextBlocks = buildNextBlocks(sliceBlocks as SourceBlock[]);
		if (nextBlocks.length !== tr.doc.childCount) return false;
		const nextSource: MarkdownSource = {
			source: nextBody,
			doc: tr.doc,
			blocks: nextBlocks,
			detached: [],
		};
		knownSources.record(nextSource);
		tr.setMeta(markdownSourceKey, { source: nextSource });
		tr.setMeta(BRIDGE_META, true);
		if (opts.programmatic) tr.setMeta("addToHistory", false);
		view.dispatch(tr);
		return true;
	}

	return false;
}

function alignFromSegments(
	oldDoc: PMNode,
	written: SerializedDocument,
	preserveCaretBlock: boolean,
): AlignedBlocks | null {
	const segments = written.segments;
	if (!segments?.nodes || segments.texts.length !== segments.nodes.length) {
		return null;
	}
	const count = segments.nodes.length;
	if (count === 0) return null;
	const trailingEmpty =
		oldDoc.childCount === count + 1 && isEmptyLine(oldDoc.lastChild);
	if (!preserveCaretBlock && trailingEmpty) return null;
	if (oldDoc.childCount !== count && !trailingEmpty) return null;

	const starts: number[] = [];
	const blocks: SourceBlock[] = [];
	let offset = 0;
	for (let i = 0; i < count; i++) {
		if (i > 0) offset += (segments.separators[i - 1] ?? "\n\n").length;
		const text = segments.texts[i] ?? "";
		const from = offset;
		const to = from + text.length;
		starts.push(from);
		blocks.push({ from, to, requires: [] });
		offset = to;
	}
	return { starts, blocks, trailingEmpty, exactSource: true };
}

export function applyIncrementalBody(
	editor: Editor,
	oldBody: string,
	nextBody: string,
	opts: { programmatic: boolean; preserveCaretBlock: boolean },
): boolean {
	if (!oldBody.trim() || !nextBody.trim()) return false;
	if (
		oldBody.includes("]:") ||
		nextBody.includes("]:") ||
		oldBody.includes("\r\n") ||
		nextBody.includes("\r\n")
	) {
		return false;
	}

	const view = editor.ctx.get(editorViewCtx);
	const oldDoc = view.state.doc;
	const sourceState = markdownSourceKey.getState(view.state);
	const currentSource = sourceState?.current ?? null;

	if (oldBody === nextBody) {
		if (opts.preserveCaretBlock) return true;
		return currentSource?.doc === oldDoc && currentSource.source === nextBody;
	}

	if (oldDoc.childCount <= 8 || unchangedRatio(oldBody, nextBody) >= 0.5) {
		const aligned = alignBlocks(
			oldDoc,
			oldBody,
			currentSource,
			opts.preserveCaretBlock,
		);
		if (
			aligned &&
			tryApplyBody(editor, oldBody, nextBody, aligned, currentSource, opts)
		) {
			return true;
		}
	}

	const canonical = canonicalSerializerFor(editor)(oldDoc);
	if (!canonical.full || canonical.full === oldBody) return false;
	if (oldDoc.childCount > 8 && unchangedRatio(canonical.full, nextBody) < 0.5) {
		return false;
	}
	const canonicalAligned = alignFromSegments(
		oldDoc,
		canonical,
		opts.preserveCaretBlock,
	);
	if (!canonicalAligned) return false;
	if (canonical.full === nextBody) {
		const nextBlocks: (SourceBlock | null)[] = [...canonicalAligned.blocks];
		if (canonicalAligned.trailingEmpty) nextBlocks.push(null);
		if (nextBlocks.length !== oldDoc.childCount) return false;
		const nextSource: MarkdownSource = {
			source: nextBody,
			doc: oldDoc,
			blocks: nextBlocks,
			detached: [],
		};
		const knownSources = editor.ctx.get<ParsedSourcesLike, "parsedSources">(
			"parsedSources",
		);
		knownSources.record(nextSource);
		const tr = view.state.tr
			.setMeta(markdownSourceKey, { source: nextSource })
			.setMeta(BRIDGE_META, true);
		if (opts.programmatic) tr.setMeta("addToHistory", false);
		view.dispatch(tr);
		return true;
	}
	return tryApplyBody(
		editor,
		canonical.full,
		nextBody,
		canonicalAligned,
		currentSource,
		opts,
	);
}
