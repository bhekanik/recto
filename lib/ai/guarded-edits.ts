import type { Nodes } from "mdast";
import { visit } from "unist-util-visit";

import type { Edit } from "../markdown/cut-marks";
import { splitFrontmatter } from "../markdown/frontmatter";
import { harmlessWords, targetKeeper } from "../markdown/kept-markup";
import { normalizeMarkdown } from "../markdown/normalize";
import { asideFromTrees, readTree } from "../markdown/parse";
import { spliceMarkdown, surroundings } from "../markdown/splice";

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

const OUTLASTS_ESCAPING = [
	/(?<![a-z\d+.-])[a-z][a-z\d+.-]*:\/\/[^\s<>()[\]"']*/gi,
	/\bwww\.[^\s<>()[\]"']*/gi,
	/\]\([^)\n]*\)?/g,
	/\]:[ \t]*\S*/g,
	/(?<![^\s@<>()[\]])[^\s@<>()[\]]+@[^\s@<>()[\]]+/g,
];
const ADDRESSES = [
	...OUTLASTS_ESCAPING,
	/<[a-z!?/][^<>\n]*>?/gi,
	/^[ \t>]*---[ \t]*\r?$/gm,
];
const DISGUISE = /[`~*\\]/g;
const FENCE = /```|~~~/;
const OPENS_FENCE = /^(?:```|~~~)/;
const ENDS_WITH_FENCE = /\n[ \t>]*(?:```|~~~)[`~]*[ \t\r]*$/;
const MAY_OPEN_A_HEADER = /^\uFEFF?\s*([-*_])[ \t]*(?:\1[ \t]*){2,}/;

function addressesIn(
	markdown: string,
	patterns: readonly RegExp[],
): Map<string, number> {
	const bare = markdown.replace(DISGUISE, "");
	const found = new Map<string, number>();
	for (const pattern of patterns) {
		for (const [address] of bare.matchAll(pattern)) {
			const key = address.trim();
			found.set(key, (found.get(key) ?? 0) + 1);
		}
	}
	return found;
}

function addressKeeper(
	source: string,
	patterns: readonly RegExp[] = ADDRESSES,
): (candidate: string) => boolean {
	const old = addressesIn(source, patterns);
	return (candidate) =>
		[...addressesIn(candidate, patterns)].every(
			([address, count]) => count <= (old.get(address) ?? 0),
		);
}

function openFencesIn(markdown: string): number {
	if (!FENCE.test(markdown)) return 0;
	const bom = markdown.startsWith("\uFEFF") ? 1 : 0;
	let open = 0;
	visit(readTree(markdown), "code", ({ position }) => {
		const written = markdown.slice(
			(position?.start.offset ?? 0) + bom,
			(position?.end.offset ?? 0) + bom,
		);
		if (OPENS_FENCE.test(written) && !ENDS_WITH_FENCE.test(written)) open++;
	});
	return open;
}

function headerOf(markdown: string): Header {
	const { frontmatter, body } = splitFrontmatter(markdown);
	return {
		block: frontmatter.trim(),
		body,
		isOpened: readTree(markdown).children[0]?.type === "yaml",
	};
}

function addsNoHeader(old: Header, now: Header): boolean {
	return now.block === old.block && (old.isOpened || !now.isOpened);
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
		if ("children" in node) for (const child of node.children) walk(child, own);
	};
	walk(readTree(markdown), "");
	return places;
}

function firstMoved(
	source: string,
	candidate: string,
	changes: readonly Change[],
): number | null {
	const old = placesIn(source);
	const now = placesIn(candidate);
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

function causeOf(
	changes: readonly Change[],
	moved: number,
): Change | undefined {
	return changes.find((change) => change.from <= moved) ?? changes.at(-1);
}

function guardFor(source: string) {
	const keepsAddresses = addressKeeper(source);
	const openFences = openFencesIn(source);
	const header = headerOf(source);
	const { frontmatter } = splitFrontmatter(source);
	const shownSource = normalizeMarkdown(source);
	const shownHeader = headerOf(shownSource);
	const keepsWritten = targetKeeper(source);
	const keepsShown = targetKeeper(shownSource);

	const keepsTargetsNear = (
		{ from, to, replacement }: ResolvedEdit,
		candidate: string,
	) => {
		if (harmlessWords(source, { from, to })(replacement)) return true;
		readTree(source);
		return asideFromTrees(() => {
			const { draft, shift } = surroundings(source, { from, to }, [
				replacement,
			]);
			const near = spliceMarkdown(
				draft,
				{ from: from - shift, to: to - shift },
				replacement,
			)?.markdown;
			if (near === undefined) {
				return (
					keepsWritten(candidate) && keepsShown(normalizeMarkdown(candidate))
				);
			}
			return (
				targetKeeper(draft)(near) &&
				targetKeeper(normalizeMarkdown(draft))(normalizeMarkdown(near))
			);
		});
	};

	const keepsHeaderAlone = (candidate: string) => {
		if (header.block !== "" && candidate.startsWith(frontmatter)) return true;
		if (header.block === "" && !MAY_OPEN_A_HEADER.test(candidate)) return true;
		return (
			addsNoHeader(header, headerOf(candidate)) &&
			addsNoHeader(shownHeader, headerOf(normalizeMarkdown(candidate)))
		);
	};

	const alone = (edit: ResolvedEdit): Change | null => {
		const { from, to, replacement } = edit;
		const quoted = source.slice(from, to);
		if (
			quoted === replacement ||
			!addressKeeper(quoted, OUTLASTS_ESCAPING)(replacement)
		) {
			return null;
		}
		readTree(source);
		const next = spliceMarkdown(source, { from, to }, replacement)?.markdown;
		if (next === undefined || next === source || !keepsAddresses(next)) {
			return null;
		}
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
		const reachesTo = Math.max(to, source.length - tail);
		const isHeader = header.block !== "" && reachesTo <= frontmatter.length;
		if (isHeader) {
			const now = headerOf(next);
			if (now.block === "" || now.body !== header.body) return null;
		} else if (!keepsHeaderAlone(next) || !keepsTargetsNear(edit, next)) {
			return null;
		}
		return {
			from: head,
			to: source.length - tail,
			insert: next.slice(head, next.length - tail),
			reachesFrom: Math.min(from, head),
			reachesTo,
			isHeader,
		};
	};

	const together = (changes: readonly Change[]): boolean => {
		const candidate = written(source, changes);
		if (!keepsAddresses(candidate)) return false;
		const headerChanges = changes.filter(({ isHeader }) => isHeader);
		const expected =
			headerChanges.length > 0
				? headerOf(written(source, headerChanges))
				: header;
		const now = headerOf(candidate);
		if (now.block !== expected.block) return false;
		if (header.block === "" && now.isOpened && !header.isOpened) return false;
		if (openFencesIn(candidate) > openFences) return false;
		if (!keepsWritten(candidate)) return false;
		const shown = normalizeMarkdown(candidate);
		if (
			headerChanges.length === 0 &&
			!addsNoHeader(shownHeader, headerOf(shown))
		)
			return false;
		return keepsShown(shown);
	};

	const movedBy = (changes: readonly Change[]) =>
		changes.length > 1
			? firstMoved(source, written(source, changes), changes)
			: null;

	return { alone, movedBy, together };
}

function guarded(
	source: string,
	edits: readonly ResolvedEdit[],
): GuardedResult {
	const { alone, movedBy, together } = guardFor(source);
	const changes: Change[] = [];
	let previousFrom = source.length;
	for (const edit of edits.toSorted((a, b) => b.from - a.from || b.to - a.to)) {
		if (edit.to > previousFrom) continue;
		const change = alone(edit);
		if (!change || change.reachesTo > previousFrom) continue;
		changes.push(change);
		previousFrom = change.reachesFrom;
	}
	const holds = (tried: Change[]) => movedBy(tried) === null && together(tried);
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
	const kept = adding([], standing);
	return { markdown: written(source, kept), applied: kept.length };
}

export function applyGuardedEdits(
	source: string,
	edits: readonly ResolvedEdit[],
): GuardedResult {
	if (edits.length === 0) return { markdown: source, applied: 0 };
	return asideFromTrees(() => guarded(source, edits));
}
