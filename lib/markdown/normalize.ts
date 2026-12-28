import type { Root } from "mdast";

import {
	blockStarts,
	changedPassages,
	differsSharply,
	type KnownText,
} from "./changed-passage";
import { addsHeader, hasHeader } from "./frontmatter";
import { readTree } from "./parse";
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

export function createMarkdownNormalizer() {
	let cached: CachedNormal | null = null;
	return (markdown: string): string => {
		const root = readTree(markdown);
		if (cached?.known.markdown === markdown) return cached.written;
		const starts = blockStarts(root);
		const incremental = cached && writeChange(cached, markdown, root, starts);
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
			cached = {
				known: { markdown, starts },
				written,
				writtenStarts,
				types: root.children.map(({ type }) => type),
			};
		} else {
			cached = null;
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
