import { diffWordsWithSpace } from "diff";
import type { Nodes, Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { type Processor, unified } from "unified";

import type { Edit } from "../markdown/cut-marks";
import { bodyOf, splitFrontmatter } from "../markdown/frontmatter";
import { headerOf as rawHeaderOf } from "../markdown/header";
import { harmlessWords } from "../markdown/kept-markup";
import {
	CANNOT_START_HEADER,
	createMarkdownNormalizer,
	startsHeader,
} from "../markdown/normalize";
import { asideFromTrees, parseMarkdown, readTree } from "../markdown/parse";
import { spliceMarkdown, surroundings } from "../markdown/splice";
import { textEdits } from "../review/merge";

export type ResolvedEdit = {
	from: number;
	to: number;
	replacement: string;
};

export type GuardedResult = { markdown: string; applied: number };

type Change = Edit & {
	reachesFrom: number;
	reachesTo: number;
	isHeader: boolean;
};

type Header = { block: string; body: string; isOpened: boolean };
type OpenFence = { from: number; to: number; container: string };
type FootnoteDefNode = Extract<Nodes, { type: "footnoteDefinition" }>;
type TargetOccurrence = { key: string; from: number; to: number };
type TargetSummary = {
	allTargets: Map<string, number>;
	previewTargets: Map<string, number>;
	addresses: Map<string, string>;
	allOccurrences: TargetOccurrence[];
	previewOccurrences: TargetOccurrence[];
};

const FENCE = /```|~~~/;
const MAY_OPEN_A_HEADER = /^\uFEFF?\s*([-*_])[ \t]*(?:\1[ \t]*){2,}/;

type FenceMarkedNode = Nodes & { data?: { fenceCount?: number } };

function markFences(this: Processor) {
	const data = this.data() as { fromMarkdownExtensions?: unknown[] };
	data.fromMarkdownExtensions ??= [];
	data.fromMarkdownExtensions.push({
		enter: {
			codeFencedFenceSequence(this: { stack: FenceMarkedNode[] }) {
				for (let i = this.stack.length - 1; i >= 0; i -= 1) {
					const node = this.stack[i];
					if (node?.type === "code") {
						node.data ??= {};
						node.data.fenceCount = (node.data.fenceCount ?? 0) + 1;
						break;
					}
				}
			},
		},
	});
}

const fenceBodyParser = unified()
	.use(remarkParse)
	.use(remarkGfm)
	.use(markFences)
	.freeze();

const fenceYamlParser = unified()
	.use(remarkParse)
	.use(remarkGfm)
	.use(remarkFrontmatter, ["yaml"])
	.use(markFences)
	.freeze();

function leadingBoms(markdown: string): number {
	let count = 0;
	while (markdown.charCodeAt(count) === 0xfeff) count += 1;
	return count;
}

function lineStartBefore(markdown: string, offset: number): number {
	for (let i = offset - 1; i >= 0; i -= 1) {
		const ch = markdown.charCodeAt(i);
		if (ch === 10 || ch === 13) return i + 1;
	}
	return 0;
}

function scanTargets(markdown: string): TargetSummary {
	const root = bodyOf(readTree(markdown), markdown);
	const bom = markdown.startsWith("\uFEFF") ? 1 : 0;
	const addresses = new Map<string, string>();
	const footnoteDefs = new Map<string, FootnoteDefNode>();
	const queue: string[] = [];

	const collect = (node: Nodes, inFootnote: boolean) => {
		if (node.type === "definition") {
			if (!addresses.has(node.identifier)) {
				addresses.set(node.identifier, node.url);
			}
			return;
		}
		if (node.type === "footnoteDefinition") {
			if (!footnoteDefs.has(node.identifier)) {
				footnoteDefs.set(node.identifier, node);
			}
			for (const child of node.children) collect(child, true);
			return;
		}
		if (node.type === "footnoteReference" && !inFootnote) {
			queue.push(node.identifier);
			return;
		}
		if ("children" in node) {
			for (const child of node.children) collect(child, inFootnote);
		}
	};
	collect(root, false);

	const reachedFootnotes = new Set<string>();
	const collectRefsInFootnote = (node: Nodes) => {
		if (node.type === "footnoteDefinition") return;
		if (node.type === "footnoteReference") {
			if (!reachedFootnotes.has(node.identifier)) queue.push(node.identifier);
			return;
		}
		if ("children" in node) {
			for (const child of node.children) collectRefsInFootnote(child);
		}
	};
	while (queue.length > 0) {
		const id = queue.pop();
		if (id === undefined || reachedFootnotes.has(id)) continue;
		reachedFootnotes.add(id);
		const def = footnoteDefs.get(id);
		if (def) {
			for (const child of def.children) collectRefsInFootnote(child);
		}
	}

	const allTargets = new Map<string, number>();
	const previewTargets = new Map<string, number>();
	const allOccurrences: TargetOccurrence[] = [];
	const previewOccurrences: TargetOccurrence[] = [];
	const recordInto = (
		map: Map<string, number>,
		list: TargetOccurrence[],
		node: Nodes,
		...target: (string | undefined)[]
	) => {
		const key = JSON.stringify(target);
		map.set(key, (map.get(key) ?? 0) + 1);
		list.push({
			key,
			from: (node.position?.start.offset ?? 0) + bom,
			to: (node.position?.end.offset ?? 0) + bom,
		});
	};

	const walk = (node: Nodes, inPreview: boolean) => {
		switch (node.type) {
			case "definition":
				recordInto(
					allTargets,
					allOccurrences,
					node,
					node.type,
					node.identifier,
					node.url,
				);
				recordInto(
					previewTargets,
					previewOccurrences,
					node,
					node.type,
					node.identifier,
					node.url,
				);
				return;
			case "footnoteDefinition": {
				recordInto(
					allTargets,
					allOccurrences,
					node,
					node.type,
					node.identifier,
				);
				recordInto(
					previewTargets,
					previewOccurrences,
					node,
					node.type,
					node.identifier,
				);
				const ownPreview =
					footnoteDefs.get(node.identifier) === node &&
					reachedFootnotes.has(node.identifier);
				for (const child of node.children) walk(child, ownPreview);
				return;
			}
			case "image":
			case "link":
				recordInto(allTargets, allOccurrences, node, node.type, node.url);
				if (inPreview) {
					recordInto(
						previewTargets,
						previewOccurrences,
						node,
						node.type,
						node.url,
					);
				}
				break;
			case "imageReference":
				recordInto(
					allTargets,
					allOccurrences,
					node,
					"image",
					addresses.get(node.identifier),
				);
				if (inPreview) {
					recordInto(
						previewTargets,
						previewOccurrences,
						node,
						"image",
						addresses.get(node.identifier),
					);
				}
				break;
			case "linkReference":
				recordInto(
					allTargets,
					allOccurrences,
					node,
					"link",
					addresses.get(node.identifier),
				);
				if (inPreview) {
					recordInto(
						previewTargets,
						previewOccurrences,
						node,
						"link",
						addresses.get(node.identifier),
					);
				}
				break;
			case "html":
				recordInto(allTargets, allOccurrences, node, node.type, node.value);
				if (inPreview) {
					recordInto(
						previewTargets,
						previewOccurrences,
						node,
						node.type,
						node.value,
					);
				}
				return;
		}
		if ("children" in node) {
			for (const child of node.children) walk(child, inPreview);
		}
	};
	walk(root, true);

	return {
		allTargets,
		previewTargets,
		addresses,
		allOccurrences,
		previewOccurrences,
	};
}

function keepsTargetMap(
	old: ReadonlyMap<string, number>,
	known: ReadonlyMap<string, number>,
	now: ReadonlyMap<string, number>,
): boolean {
	for (const [target, count] of now) {
		if (target.startsWith('["link"')) {
			if (!known.has(target)) return false;
		} else if (count > (old.get(target) ?? 0)) {
			return false;
		}
	}
	return true;
}

function keepsTargets(
	old: TargetSummary,
	known: TargetSummary,
	changed: string,
): boolean {
	const now = scanTargets(changed);
	if (!keepsTargetMap(old.allTargets, known.allTargets, now.allTargets)) {
		return false;
	}
	if (
		!keepsTargetMap(
			old.previewTargets,
			known.previewTargets,
			now.previewTargets,
		)
	) {
		return false;
	}
	for (const [label, url] of now.addresses) {
		if ((known.addresses.get(label) ?? url) !== url) return false;
	}
	return true;
}

const MAX_BOUNDARY_DIFF = 8_192;

function openFencesIn(markdown: string): OpenFence[] {
	const { frontmatter, body } = splitFrontmatter(markdown);
	if (!FENCE.test(body)) return [];
	const bom = markdown.startsWith("\uFEFF") ? 1 : 0;
	const hasValidHeader = frontmatter.trim() !== "";
	const root = (
		hasValidHeader
			? fenceYamlParser.parse(markdown)
			: fenceBodyParser.parse(markdown)
	) as Root;
	const children =
		hasValidHeader && root.children[0]?.type === "yaml"
			? root.children.slice(1)
			: root.children;
	const open: OpenFence[] = [];
	const walk = (node: FenceMarkedNode, container: string) => {
		if (node.type === "code") {
			if (node.data?.fenceCount === 1) {
				const start = (node.position?.start.offset ?? 0) + bom;
				const end = (node.position?.end.offset ?? 0) + bom;
				open.push({
					from: lineStartBefore(markdown, start),
					to: end,
					container,
				});
			}
			return;
		}
		if ("children" in node) {
			const nextContainer = `${container}/${node.type}`;
			for (const nested of node.children) walk(nested, nextContainer);
		}
	};
	for (const child of children) walk(child, "");
	return open;
}

function mapOffset(offset: number, edits: readonly Edit[]): number | null {
	let shift = 0;
	for (const edit of edits) {
		if (edit.from < offset && offset < edit.to) return null;
		if (edit.to <= offset) {
			shift += edit.insert.length - (edit.to - edit.from);
		}
	}
	return offset + shift;
}

function firstBoundaryInEdit(
	oldText: string,
	newText: string,
	oldBase: number,
	newBase: number,
	offset: number,
): number | null {
	if (
		oldText.length > MAX_BOUNDARY_DIFF ||
		newText.length > MAX_BOUNDARY_DIFF
	) {
		if (oldBase < offset) return newBase;
		const refined = firstBoundaryInEdit(
			oldText.slice(0, MAX_BOUNDARY_DIFF),
			newText.slice(0, MAX_BOUNDARY_DIFF),
			oldBase,
			newBase,
			offset,
		);
		if (refined !== null) return refined;
		const match = newText.search(/\S/);
		return match < 0 ? null : newBase + match;
	}
	let oldPos = oldBase;
	let newPos = newBase;
	let fallback: number | null = null;
	for (const part of diffWordsWithSpace(oldText, newText)) {
		if (part.removed) {
			oldPos += part.value.length;
			continue;
		}
		if (part.added) {
			if (fallback === null && oldPos >= offset) {
				const match = part.value.search(/\S/);
				if (match >= 0) fallback = newPos + match;
			}
			newPos += part.value.length;
			continue;
		}
		const skip = Math.max(0, offset - oldPos);
		if (skip < part.value.length) {
			const match = part.value.slice(skip).search(/\S/);
			if (match >= 0) {
				const unchangedAt = newPos + skip + match;
				return fallback === null
					? unchangedAt
					: Math.min(fallback, unchangedAt);
			}
		}
		oldPos += part.value.length;
		newPos += part.value.length;
	}
	return fallback;
}

function firstUntouchedAfter(
	source: string,
	offset: number,
	edits: readonly Edit[],
): number {
	const ascending = edits.toSorted((a, b) => a.from - b.from);
	let at = 0;
	let shift = 0;
	const scanGap = (from: number, to: number): number | null => {
		const start = Math.max(from, offset);
		if (start >= to) return null;
		const match = source.slice(start, to).search(/\S/);
		return match < 0 ? null : start + match + shift;
	};
	for (const edit of ascending) {
		const hit = scanGap(at, edit.from);
		if (hit !== null) return hit;
		if (edit.to > offset) {
			const touchedAfter = source.slice(Math.max(edit.from, offset), edit.to);
			if (/\S/.test(touchedAfter)) {
				const boundary = firstBoundaryInEdit(
					source.slice(edit.from, edit.to),
					edit.insert,
					edit.from,
					edit.from + shift,
					offset,
				);
				if (boundary !== null) return boundary;
			}
		}
		at = edit.to;
		shift += edit.insert.length - (edit.to - edit.from);
	}
	return scanGap(at, source.length) ?? source.length + shift;
}

function keepsClosedFences(
	ownerBase: string,
	merged: string,
	oldOpen?: readonly OpenFence[],
	edits?: readonly Edit[],
): boolean {
	const nowOpen = openFencesIn(merged);
	if (nowOpen.length === 0) return true;
	const baseline = oldOpen ?? openFencesIn(ownerBase);
	if (nowOpen.length > baseline.length) return false;
	const applied = edits ?? textEdits(ownerBase, merged);
	const allowed = baseline.flatMap((fence) => {
		const mappedFrom = mapOffset(fence.from, applied);
		if (mappedFrom === null) return [];
		return [
			{
				from: mappedFrom,
				limit: firstUntouchedAfter(ownerBase, fence.to, applied),
				container: fence.container,
			},
		];
	});
	return nowOpen.every((fence) =>
		allowed.some(
			(prev) =>
				prev.container === fence.container &&
				prev.from === fence.from &&
				fence.to <= prev.limit,
		),
	);
}

function headerEndOffset(markdown: string): number {
	const bom = markdown.startsWith("\uFEFF") ? 1 : 0;
	const raw = rawHeaderOf(bom ? markdown.slice(bom) : markdown);
	return raw === "" ? 0 : bom + raw.length;
}

function headerOf(markdown: string): Header {
	const { frontmatter, body } = splitFrontmatter(markdown);
	const bom = markdown.startsWith("\uFEFF") ? 1 : 0;
	const raw = rawHeaderOf(bom ? markdown.slice(bom) : markdown);
	const isOpened =
		raw !== "" && parseMarkdown(raw).children[0]?.type === "yaml";
	return {
		block: frontmatter.trim(),
		body,
		isOpened,
	};
}

function addsNoHeader(old: Header, now: Header): boolean {
	return now.block === old.block && (old.isOpened || !now.isOpened);
}

function keepsValidFrontmatter(
	ownerBase: string,
	merged: string,
	edits: readonly Edit[],
): boolean {
	const old = headerOf(ownerBase);
	const now = headerOf(merged);
	if (old.block === "") {
		return addsNoHeader(old, now) && !startsHeader(ownerBase, merged);
	}
	if (now.block === "" || leadingBoms(merged) > leadingBoms(ownerBase)) {
		return false;
	}
	const oldEnd = headerEndOffset(ownerBase);
	const newEnd = headerEndOffset(merged);
	if (oldEnd === 0 || newEnd === 0) return false;
	let shift = 0;
	for (const edit of edits) {
		if (edit.from < oldEnd && edit.to > oldEnd) return false;
		if (edit.to <= oldEnd && edit.from < oldEnd) {
			shift += edit.insert.length - (edit.to - edit.from);
		}
	}
	const mappedEnd = oldEnd + shift;
	return newEnd === mappedEnd;
}

function keepsValidNormalizedFrontmatter(
	shownBase: string,
	shownMerged: string,
): boolean {
	const old = headerOf(shownBase);
	const now = headerOf(shownMerged);
	if (old.block === "") {
		return addsNoHeader(old, now) && !startsHeader(shownBase, shownMerged);
	}
	return now.block !== "";
}

function written(source: string, changes: readonly Change[]): string {
	return changes
		.toSorted((a, b) => b.from - a.from || b.to - a.to)
		.reduce(
			(text, { from, to, insert }) =>
				text.slice(0, from) + insert + text.slice(to),
			source,
		);
}

function placesIn(markdown: string): string[] {
	const bom = markdown.startsWith("\uFEFF") ? 1 : 0;
	const places = new Array<string>(markdown.length).fill("");
	const walk = (node: Nodes, outer: string) => {
		const own = node.type === "text" ? outer : `${outer}/${node.type}`;
		const from = node.position?.start.offset ?? 0;
		const to = node.position?.end.offset ?? 0;
		places.fill(own, from + bom, to + bom);
		if (node.type === "code") {
			const start = markdown.slice(from + bom, to + bom).search(/\S/);
			if (start >= 0)
				places[from + bom + start] = JSON.stringify([
					own,
					node.lang,
					node.value,
				]);
		}
		if ("children" in node) for (const child of node.children) walk(child, own);
	};
	walk(bodyOf(readTree(markdown), markdown), "");
	return places;
}

function firstMoved(
	source: string,
	old: readonly string[],
	candidate: string,
	changes: readonly Change[],
): number | null {
	const now = asideFromTrees(() => placesIn(candidate));
	let at = 0;
	let shift = 0;
	const movedBefore = (end: number) => {
		for (; at < end; at++) {
			if (/\S/.test(source[at] ?? "") && old[at] !== now[at + shift]) {
				return at;
			}
		}
		return null;
	};
	for (const change of changes.toSorted((a, b) => a.from - b.from)) {
		const moved = movedBefore(change.from);
		if (moved !== null) return moved;
		at = change.to;
		shift += change.insert.length - (change.to - change.from);
	}
	return movedBefore(source.length);
}

function badTargetCauses(
	known: TargetSummary,
	candidate: string,
	changes: readonly Change[],
): { permanent: Set<Change>; retryable: Set<Change> } {
	const now = scanTargets(candidate);
	const ascending = changes.toSorted((a, b) => a.from - b.from);
	const ranges: { from: number; to: number; change: Change }[] = [];
	let shift = 0;
	for (const change of ascending) {
		const from = change.from + shift;
		const to = from + change.insert.length;
		ranges.push({ from, to, change });
		shift += change.insert.length - (change.to - change.from);
	}
	const permanent = new Set<Change>();
	const retryable = new Set<Change>();
	const collectCauses = (
		knownMap: ReadonlyMap<string, number>,
		nowMap: ReadonlyMap<string, number>,
		occurrences: readonly TargetOccurrence[],
	) => {
		const addedKeys = new Set<string>();
		const grownKeys = new Set<string>();
		for (const [key, count] of nowMap) {
			const previous = knownMap.get(key) ?? 0;
			const isBad = key.startsWith('["link"')
				? !knownMap.has(key)
				: count > previous;
			if (!isBad) continue;
			if (previous === 0) addedKeys.add(key);
			else grownKeys.add(key);
		}
		if (addedKeys.size === 0 && grownKeys.size === 0) return;
		for (const { key, from, to } of occurrences) {
			const isAdded = addedKeys.has(key);
			if (!isAdded && !grownKeys.has(key)) continue;
			const hit = ranges.findLast(
				(range) => range.from < to && from < range.to,
			);
			if (!hit) continue;
			if (isAdded) permanent.add(hit.change);
			else retryable.add(hit.change);
		}
	};
	collectCauses(known.allTargets, now.allTargets, now.allOccurrences);
	collectCauses(
		known.previewTargets,
		now.previewTargets,
		now.previewOccurrences,
	);
	return { permanent, retryable };
}

function causeOf(
	changes: readonly Change[],
	moved: number,
): Change | undefined {
	return changes.find((change) => change.from <= moved) ?? changes.at(-1);
}

function guardFor(source: string) {
	readTree(source);
	const knownWritten = scanTargets(source);
	const openFences = openFencesIn(source);
	const header = headerOf(source);
	const { frontmatter } = splitFrontmatter(source);
	const sourceBoms = leadingBoms(source);
	const normalizeMarkdown = createMarkdownNormalizer();
	const shownSource = normalizeMarkdown(source);
	const shownHeader = headerOf(shownSource);
	const shownOpenFences = openFencesIn(shownSource);
	const knownShown = scanTargets(shownSource);
	readTree(source);

	let cachedPlaces: string[] | null = null;
	const sourcePlaces = () => (cachedPlaces ??= placesIn(source));

	const keepsTargetsNear = (
		{ from, to, replacement }: ResolvedEdit,
		change: { from: number; to: number; insert: string },
		candidate: string,
	) => {
		if (harmlessWords(source, { from, to })(replacement)) return true;
		readTree(source);
		return asideFromTrees(() => {
			const { draft, shift } = surroundings(
				source,
				{ from: Math.min(from, change.from), to: Math.max(to, change.to) },
				[change.insert],
			);
			const localFrom = change.from - shift;
			const localTo = change.to - shift;
			if (
				localFrom < 0 ||
				localTo > draft.length ||
				draft.slice(localFrom, localTo) !== source.slice(change.from, change.to)
			) {
				return (
					keepsTargets(knownWritten, knownWritten, candidate) &&
					keepsTargets(knownShown, knownShown, normalizeMarkdown(candidate))
				);
			}
			const near =
				draft.slice(0, localFrom) + change.insert + draft.slice(localTo);
			if (!keepsTargets(scanTargets(draft), knownWritten, near)) return false;
			const localNormalizer = createMarkdownNormalizer();
			const shownDraft = localNormalizer(draft);
			const shownNear = localNormalizer(near);
			return keepsTargets(scanTargets(shownDraft), knownShown, shownNear);
		});
	};

	const keepsHeaderAlone = (candidate: string) => {
		if (header.block !== "" && candidate.startsWith(frontmatter)) return true;
		if (
			header.block === "" &&
			shownHeader.block === "" &&
			CANNOT_START_HEADER.test(candidate)
		)
			return true;
		return asideFromTrees(
			() =>
				addsNoHeader(header, headerOf(candidate)) &&
				addsNoHeader(shownHeader, headerOf(normalizeMarkdown(candidate))) &&
				(header.block !== "" || !startsHeader(source, candidate)),
		);
	};

	const alone = (edit: ResolvedEdit): Change | null => {
		const { from, to, replacement } = edit;
		if (source.slice(from, to) === replacement) return null;
		if (header.block === "") {
			const raw = source.slice(0, from) + replacement + source.slice(to);
			if (
				MAY_OPEN_A_HEADER.test(raw) &&
				(!addsNoHeader(header, headerOf(raw)) || startsHeader(source, raw))
			) {
				return null;
			}
		}
		readTree(source);
		const next = spliceMarkdown(source, { from, to }, replacement)?.markdown;
		if (next === undefined || next === source) return null;
		const shorter = Math.min(source.length, next.length);
		let head = 0;
		while (head < shorter && source[head] === next[head]) head++;
		let tail = 0;
		while (
			tail < shorter - head &&
			source[source.length - 1 - tail] === next[next.length - 1 - tail]
		) {
			tail++;
		}
		const changeSpan = {
			from: head,
			to: source.length - tail,
			insert: next.slice(head, next.length - tail),
		};
		const reachesTo = Math.max(to, changeSpan.to);
		const isHeader = header.block !== "" && reachesTo <= frontmatter.length;
		if (isHeader) {
			const now = headerOf(next);
			if (
				now.block === "" ||
				now.body !== header.body ||
				leadingBoms(next) > sourceBoms
			) {
				return null;
			}
		} else if (
			!keepsHeaderAlone(next) ||
			!keepsTargetsNear(edit, changeSpan, next)
		) {
			return null;
		}
		return {
			...changeSpan,
			reachesFrom: Math.min(from, head),
			reachesTo,
			isHeader,
		};
	};

	const together = (changes: readonly Change[]): boolean =>
		asideFromTrees(() => {
			const candidate = written(source, changes);
			const headerChanges = changes.filter(({ isHeader }) => isHeader);
			const expected =
				headerChanges.length > 0
					? headerOf(written(source, headerChanges))
					: header;
			const now = headerOf(candidate);
			if (header.block !== "") {
				if (
					now.block === "" ||
					expected.body !== header.body ||
					leadingBoms(candidate) > sourceBoms
				) {
					return false;
				}
				const bodyChanges = changes.filter(({ isHeader }) => !isHeader);
				const expectedBody = written(source, bodyChanges).slice(
					frontmatter.length,
				);
				if (now.body !== expectedBody) return false;
			}
			if (now.block !== expected.block) return false;
			if (
				header.block === "" &&
				((now.isOpened && !header.isOpened) || startsHeader(source, candidate))
			) {
				return false;
			}
			if (!keepsClosedFences(source, candidate, openFences, changes)) {
				return false;
			}
			if (!keepsTargets(knownWritten, knownWritten, candidate)) return false;
			const shown = normalizeMarkdown(candidate);
			if (
				headerChanges.length === 0 &&
				!addsNoHeader(shownHeader, headerOf(shown))
			) {
				return false;
			}
			if (header.block === "" && startsHeader(shownSource, shown)) {
				return false;
			}
			if (
				header.block !== "" &&
				headerChanges.length > 0 &&
				headerOf(shown).block === ""
			) {
				return false;
			}
			if (!keepsClosedFences(shownSource, shown, shownOpenFences)) {
				return false;
			}
			return keepsTargets(knownShown, knownShown, shown);
		});

	const movedBy = (changes: readonly Change[]) =>
		changes.length > 1
			? firstMoved(source, sourcePlaces(), written(source, changes), changes)
			: null;

	const badTargetsIn = (changes: readonly Change[]) =>
		changes.length > 1
			? asideFromTrees(() =>
					badTargetCauses(knownWritten, written(source, changes), changes),
				)
			: { permanent: new Set<Change>(), retryable: new Set<Change>() };

	return { alone, badTargetsIn, movedBy, together };
}

function guarded(
	source: string,
	edits: readonly ResolvedEdit[],
): GuardedResult {
	const { alone, badTargetsIn, movedBy, together } = guardFor(source);
	const changes: Change[] = [];
	let previousFrom = source.length;
	for (const edit of edits.toSorted((a, b) => b.from - a.from || b.to - a.to)) {
		if (edit.to > previousFrom) continue;
		const change = alone(edit);
		if (!change || change.reachesTo > previousFrom) continue;
		changes.push(change);
		previousFrom = change.reachesFrom;
	}
	if (changes.length === 0) return { markdown: source, applied: 0 };
	const holds = (tried: Change[]) => together(tried) && movedBy(tried) === null;
	const adding = (kept: Change[], group: Change[]): Change[] => {
		if (group.length === 0) return kept;
		const tried = [...kept, ...group];
		if (holds(tried)) return tried;
		if (group.length === 1) return kept;
		const half = Math.ceil(group.length / 2);
		return adding(adding(kept, group.slice(0, half)), group.slice(half));
	};
	let standing = changes;
	for (let moved = movedBy(standing); moved !== null; ) {
		const cause = causeOf(standing, moved);
		standing = standing.filter((change) => change !== cause);
		moved = movedBy(standing);
	}
	if (standing.length === 0) return { markdown: source, applied: 0 };
	if (together(standing)) {
		return { markdown: written(source, standing), applied: standing.length };
	}
	const retryable: Change[] = [];
	for (
		let bad = badTargetsIn(standing);
		bad.permanent.size > 0 || bad.retryable.size > 0;
	) {
		for (const change of standing) {
			if (bad.retryable.has(change) && !bad.permanent.has(change)) {
				retryable.push(change);
			}
		}
		standing = standing.filter(
			(change) => !bad.permanent.has(change) && !bad.retryable.has(change),
		);
		bad = badTargetsIn(standing);
	}
	if (standing.length > 0 && movedBy(standing) === null && together(standing)) {
		const kept = retryable.length > 0 ? adding(standing, retryable) : standing;
		return { markdown: written(source, kept), applied: kept.length };
	}
	const kept = adding([], [...standing, ...retryable]);
	return { markdown: written(source, kept), applied: kept.length };
}

export function applyGuardedEdits(
	source: string,
	edits: readonly ResolvedEdit[],
): GuardedResult {
	if (edits.length === 0) return { markdown: source, applied: 0 };
	return asideFromTrees(() => guarded(source, edits));
}

export function isSafeReviewAccept(ownerBase: string, merged: string): boolean {
	if (merged === ownerBase) return true;
	return asideFromTrees(() => {
		readTree(ownerBase);
		const knownWritten = scanTargets(ownerBase);
		const openWritten = openFencesIn(ownerBase);
		const edits = textEdits(ownerBase, merged);
		if (!keepsValidFrontmatter(ownerBase, merged, edits)) return false;
		if (!keepsClosedFences(ownerBase, merged, openWritten, edits)) return false;
		if (!keepsTargets(knownWritten, knownWritten, merged)) return false;

		const normalizeMarkdown = createMarkdownNormalizer();
		const shownBase = normalizeMarkdown(ownerBase);
		const knownShown = scanTargets(shownBase);
		const openShown = openFencesIn(shownBase);
		const shownMerged = normalizeMarkdown(merged);
		if (!keepsValidNormalizedFrontmatter(shownBase, shownMerged)) return false;
		if (!keepsClosedFences(shownBase, shownMerged, openShown)) return false;
		return keepsTargets(knownShown, knownShown, shownMerged);
	});
}
