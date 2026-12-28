import type { Root } from "mdast";

import {
	blockStarts,
	changedPassages,
	differsSharply,
	type KnownText,
	NEXT_BLOCK,
} from "./changed-passage";
import { addsHeader, hasHeader } from "./frontmatter";
import { parseMarkdown, readTree } from "./parse";
import {
	stringifyMdast,
	topBlockStarts,
	writeBeforeNextWithStarts,
} from "./serialize";

type ChildType = Root["children"][number]["type"];

type CachedNormal = {
	known: KnownText;
	written: string;
	writtenStarts: readonly number[];
	types: readonly ChildType[];
};

export const CANNOT_START_HEADER = /^(?:\p{L}|#{1,6}[ \t])/u;

function hasSpecialJoin(
	left: ChildType | undefined,
	right: ChildType | undefined,
): boolean {
	return (
		(left === "definition" && right === "definition") ||
		(left === "list" && right === "list")
	);
}

function writeChange(
	cached: CachedNormal,
	markdown: string,
	{ children }: Readonly<Root>,
	starts: readonly number[],
): { written: string; writtenStarts: number[] | null } | null {
	if (differsSharply(cached.known.markdown.length, markdown.length))
		return null;
	for (const { from, to, before, after, isLast } of changedPassages(
		cached.known,
		markdown,
	)) {
		if (from === 0 && isLast) return null;
		const first = from === 0 ? 0 : starts.indexOf(from);
		const end = isLast ? starts.length : starts.indexOf(to);
		if (first < 0 || end < 0) continue;
		if (first !== before) continue;
		if (!isLast && cached.types.length - after !== children.length - end)
			continue;
		const changed = children.slice(first, end);
		if (changed.length === 0 && isLast) continue;
		const prevType = before > 0 ? cached.types[before - 1] : undefined;
		const oldFirstType = cached.types[before];
		const oldLastType = after > 0 ? cached.types[after - 1] : undefined;
		const nextType = isLast ? undefined : cached.types[after];
		const newFirstType = changed[0]?.type ?? nextType;
		const newLastType = changed.at(-1)?.type ?? prevType;
		if (
			prevType &&
			(hasSpecialJoin(prevType, oldFirstType) ||
				hasSpecialJoin(prevType, newFirstType))
		) {
			continue;
		}
		if (
			nextType &&
			(hasSpecialJoin(oldLastType, nextType) ||
				hasSpecialJoin(newLastType, nextType))
		) {
			continue;
		}
		const writtenFrom = before === 0 ? 0 : cached.writtenStarts[before];
		if (writtenFrom === undefined) continue;
		if (changed.length === 0) {
			const writtenTo = cached.writtenStarts[after];
			if (writtenTo === undefined) continue;
			const delta = writtenFrom - writtenTo;
			return {
				written:
					cached.written.slice(0, writtenFrom) +
					cached.written.slice(writtenTo),
				writtenStarts: [
					...cached.writtenStarts.slice(0, before),
					...cached.writtenStarts.slice(after).map((at) => at + delta),
				],
			};
		}
		if (isLast) {
			const tail: Root = { type: "root", children: changed };
			const mid = stringifyMdast(tail);
			const midStarts = topBlockStarts(tail);
			return {
				written: cached.written.slice(0, writtenFrom) + mid,
				writtenStarts: midStarts
					? [
							...cached.writtenStarts.slice(0, before),
							...midStarts.map((at) => writtenFrom + at),
						]
					: null,
			};
		}
		const writtenTo = cached.writtenStarts[after];
		if (writtenTo === undefined) continue;
		const { markdown: mid, starts: midStarts } =
			writeBeforeNextWithStarts(changed);
		const delta = writtenFrom + mid.length - writtenTo;
		return {
			written:
				cached.written.slice(0, writtenFrom) +
				mid +
				cached.written.slice(writtenTo),
			writtenStarts: midStarts
				? [
						...cached.writtenStarts.slice(0, before),
						...midStarts.map((at) => writtenFrom + at),
						...cached.writtenStarts.slice(after).map((at) => at + delta),
					]
				: null,
		};
	}
	return null;
}

function changedSpan(a: string, b: string): number {
	const min = Math.min(a.length, b.length);
	let start = 0;
	while (start < min && a.charCodeAt(start) === b.charCodeAt(start)) start += 1;
	const remaining = min - start;
	let end = 0;
	while (
		end < remaining &&
		a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)
	) {
		end += 1;
	}
	return Math.max(a.length, b.length) - start - end;
}

const SAFE_WRITTEN_TYPES: ReadonlySet<ChildType> = new Set([
	"yaml",
	"heading",
	"paragraph",
	"blockquote",
	"list",
	"code",
	"thematicBreak",
	"table",
]);

function isSafeWrittenBase(entry: CachedNormal): boolean {
	if (
		entry.written.includes("]:") ||
		entry.written.includes("\n\n\n") ||
		entry.written.includes("&#65279;") ||
		entry.written.startsWith("\uFEFF") ||
		(entry.written.startsWith("---") && entry.types[0] !== "yaml") ||
		(entry.known.markdown !== entry.written &&
			entry.known.markdown.includes("&#"))
	) {
		return false;
	}
	for (const type of entry.types) {
		if (!SAFE_WRITTEN_TYPES.has(type)) return false;
	}
	return true;
}

function writeChangeFromWritten(
	entry: CachedNormal,
	markdown: string,
): CachedNormal | null {
	if (
		!isSafeWrittenBase(entry) ||
		markdown.includes("]:") ||
		markdown.includes("&#65279;") ||
		differsSharply(entry.written.length, markdown.length)
	) {
		return null;
	}
	const baseKnown: KnownText = {
		markdown: entry.written,
		starts: entry.writtenStarts,
	};
	for (const { from, to, before, after, isLast } of changedPassages(
		baseKnown,
		markdown,
	)) {
		if (from === 0 && isLast) return null;
		const source = markdown.slice(from, to);
		const read = parseMarkdown(isLast ? source : source + NEXT_BLOCK);
		if (!isLast) {
			const next = read.children.pop();
			if (next?.position?.start.offset !== source.length) continue;
		}
		const changed = read.children;
		if (changed.length === 0 && isLast) continue;
		const prevType = before > 0 ? entry.types[before - 1] : undefined;
		const oldFirstType = entry.types[before];
		const oldLastType = after > 0 ? entry.types[after - 1] : undefined;
		const nextType = isLast ? undefined : entry.types[after];
		const newFirstType = changed[0]?.type ?? nextType;
		const newLastType = changed.at(-1)?.type ?? prevType;
		if (
			prevType &&
			(hasSpecialJoin(prevType, oldFirstType) ||
				hasSpecialJoin(prevType, newFirstType))
		) {
			continue;
		}
		if (
			nextType &&
			(hasSpecialJoin(oldLastType, nextType) ||
				hasSpecialJoin(newLastType, nextType))
		) {
			continue;
		}
		const writtenFrom = before === 0 ? 0 : entry.writtenStarts[before];
		if (writtenFrom === undefined) continue;
		const shiftIn = markdown.length - entry.written.length;
		const changedStarts = blockStarts(read).map((at) => from + at);
		const nextKnownStarts = [
			...entry.writtenStarts.slice(0, before),
			...changedStarts,
			...(isLast
				? []
				: entry.writtenStarts.slice(after).map((at) => at + shiftIn)),
		];
		const nextTypes: ChildType[] = [
			...entry.types.slice(0, before),
			...changed.map(({ type }) => type),
			...(isLast ? [] : entry.types.slice(after)),
		];
		if (changed.length === 0) {
			const writtenTo = entry.writtenStarts[after];
			if (writtenTo === undefined) continue;
			const delta = writtenFrom - writtenTo;
			return {
				known: { markdown, starts: nextKnownStarts },
				written:
					entry.written.slice(0, writtenFrom) + entry.written.slice(writtenTo),
				writtenStarts: [
					...entry.writtenStarts.slice(0, before),
					...entry.writtenStarts.slice(after).map((at) => at + delta),
				],
				types: nextTypes,
			};
		}
		if (isLast) {
			const tail: Root = { type: "root", children: changed };
			const mid = stringifyMdast(tail);
			const midStarts = topBlockStarts(tail);
			if (!midStarts || midStarts.length !== changed.length) return null;
			return {
				known: { markdown, starts: nextKnownStarts },
				written: entry.written.slice(0, writtenFrom) + mid,
				writtenStarts: [
					...entry.writtenStarts.slice(0, before),
					...midStarts.map((at) => writtenFrom + at),
				],
				types: nextTypes,
			};
		}
		const writtenTo = entry.writtenStarts[after];
		if (writtenTo === undefined) continue;
		const { markdown: mid, starts: midStarts } =
			writeBeforeNextWithStarts(changed);
		if (!midStarts || midStarts.length !== changed.length) return null;
		const delta = writtenFrom + mid.length - writtenTo;
		return {
			known: { markdown, starts: nextKnownStarts },
			written:
				entry.written.slice(0, writtenFrom) +
				mid +
				entry.written.slice(writtenTo),
			writtenStarts: [
				...entry.writtenStarts.slice(0, before),
				...midStarts.map((at) => writtenFrom + at),
				...entry.writtenStarts.slice(after).map((at) => at + delta),
			],
			types: nextTypes,
		};
	}
	return null;
}

export function createMarkdownNormalizer() {
	let cached: CachedNormal[] = [];
	return (markdown: string): string => {
		const exact = cached.find((entry) => entry.known.markdown === markdown);
		if (exact) {
			if (cached[0] !== exact) {
				cached = [exact, ...cached.filter((entry) => entry !== exact)];
			}
			return exact.written;
		}
		const exactWritten = cached.find(
			(entry) => entry.written === markdown && isSafeWrittenBase(entry),
		);
		if (exactWritten) {
			const canonicalEntry: CachedNormal = {
				known: { markdown, starts: exactWritten.writtenStarts },
				written: markdown,
				writtenStarts: exactWritten.writtenStarts,
				types: exactWritten.types,
			};
			cached = [
				canonicalEntry,
				...cached.filter((entry) => entry.known.markdown !== markdown),
			].slice(0, 6);
			return markdown;
		}
		if (cached.length > 0) {
			const writtenCandidates = cached
				.filter((entry) => isSafeWrittenBase(entry))
				.map((entry) => ({
					entry,
					span: changedSpan(entry.written, markdown),
				}))
				.filter(
					({ entry, span }) =>
						span < Math.max(entry.written.length, markdown.length) * 0.5,
				)
				.sort((a, b) => a.span - b.span);
			for (const { entry } of writtenCandidates) {
				const fromWritten = writeChangeFromWritten(entry, markdown);
				if (fromWritten) {
					cached = [
						fromWritten,
						...cached.filter((item) => item.known.markdown !== markdown),
					].slice(0, 6);
					return fromWritten.written;
				}
			}
		}
		const root = readTree(markdown);
		const starts = blockStarts(root);
		let incremental: {
			written: string;
			writtenStarts: number[] | null;
		} | null = null;
		if (cached.length > 0) {
			const ordered =
				cached.length === 1
					? cached
					: [...cached].sort(
							(a, b) =>
								changedSpan(a.known.markdown, markdown) -
								changedSpan(b.known.markdown, markdown),
						);
			for (const entry of ordered) {
				const candidate = writeChange(entry, markdown, root, starts);
				if (candidate) {
					incremental = candidate;
					break;
				}
			}
		}
		let written: string;
		let writtenStarts: readonly number[] | null;
		if (incremental) {
			written = incremental.written;
			writtenStarts = incremental.writtenStarts;
		} else {
			written = stringifyMdast(root);
			writtenStarts = written === markdown ? starts : topBlockStarts(root);
		}
		if (writtenStarts && writtenStarts.length === root.children.length) {
			const nextEntry: CachedNormal = {
				known: { markdown, starts },
				written,
				writtenStarts,
				types: root.children.map(({ type }) => type),
			};
			cached = [
				nextEntry,
				...cached.filter((entry) => entry.known.markdown !== markdown),
			].slice(0, 6);
		}
		return written;
	};
}

export const normalizeMarkdown = createMarkdownNormalizer();

export function startsHeader(old: string, written: string): boolean {
	if (CANNOT_START_HEADER.test(written)) return false;
	if (addsHeader(old, written)) return true;
	if (hasHeader(written)) return false;
	let current = written;
	for (let step = 0; step < 6; step += 1) {
		const normalized = normalizeMarkdown(current);
		if (addsHeader(old, normalized) || addsHeader(written, normalized)) {
			return true;
		}
		const stripped = normalized.replace(/^[ \t\r\n\f\uFEFF]+/, "");
		if (addsHeader(old, stripped) || addsHeader(written, stripped)) {
			return true;
		}
		if (stripped === current) return false;
		current = stripped;
	}
	return true;
}

let latest: { saved: string; shown: string } | null = null;

export function isShownFormOf(shown: string, saved: string): boolean {
	if (shown === saved) return true;
	if (latest?.saved !== saved)
		latest = { saved, shown: normalizeMarkdown(saved) };
	return shown === latest.shown;
}
