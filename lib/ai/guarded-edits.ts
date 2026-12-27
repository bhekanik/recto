import type { Edit } from "../markdown/cut-marks";
import { splitFrontmatter } from "../markdown/frontmatter";
import { targetKeeper } from "../markdown/kept-markup";
import { normalizeMarkdown } from "../markdown/normalize";
import { readTree } from "../markdown/parse";
import { spliceMarkdown } from "../markdown/splice";

export type ResolvedEdit = {
	from: number;
	to: number;
	replacement: string;
};

export type GuardedResult = { markdown: string; applied: number };

function headerOf(markdown: string) {
	const { frontmatter, body } = splitFrontmatter(markdown);
	return {
		block: frontmatter.trim(),
		body,
		isOpened: readTree(markdown).children[0]?.type === "yaml",
	};
}

function keeperOf(before: string): (after: string) => boolean {
	const old = headerOf(before);
	const keepsTargets = targetKeeper(before);
	return (after) => {
		const now = headerOf(after);
		const isHeaderKept =
			now.block === old.block ||
			(old.block !== "" && now.block !== "" && now.body === old.body);
		return (
			(old.isOpened || !now.isOpened) && isHeaderKept && keepsTargets(after)
		);
	};
}

function safetyCheck(source: string): (candidate: string) => boolean {
	const keepsWritten = keeperOf(source);
	const keepsNormalized = keeperOf(normalizeMarkdown(source));
	return (candidate) =>
		keepsWritten(candidate) && keepsNormalized(normalizeMarkdown(candidate));
}

type Change = Edit & { reachesFrom: number; reachesTo: number };

function changeFor(
	source: string,
	{ from, to, replacement }: ResolvedEdit,
): Change | null {
	if (source.slice(from, to) === replacement) return null;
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
	return {
		from: head,
		to: source.length - tail,
		insert: next.slice(head, next.length - tail),
		reachesFrom: Math.min(from, head),
		reachesTo: Math.max(to, source.length - tail),
	};
}

function apartChanges(
	source: string,
	edits: readonly ResolvedEdit[],
): Change[] {
	const changes: Change[] = [];
	let previousFrom = source.length;
	for (const edit of edits.toSorted((a, b) => b.from - a.from)) {
		if (edit.to > previousFrom) continue;
		const change = changeFor(source, edit);
		if (!change || change.reachesTo > previousFrom) continue;
		changes.push(change);
		previousFrom = change.reachesFrom;
	}
	return changes;
}

function written(source: string, changes: readonly Change[]): string {
	return changes
		.toSorted((a, b) => b.from - a.from)
		.reduce(
			(text, { from, to, insert }) =>
				text.slice(0, from) + insert + text.slice(to),
			source,
		);
}

export function applyGuardedEdits(
	source: string,
	edits: readonly ResolvedEdit[],
): GuardedResult {
	const changes = apartChanges(source, edits);
	if (changes.length === 0) return { markdown: source, applied: 0 };
	const isSafe = safetyCheck(source);
	const adding = (kept: Change[], group: Change[]): Change[] => {
		const tried = [...kept, ...group];
		if (isSafe(written(source, tried))) return tried;
		if (group.length === 1) return kept;
		const half = Math.ceil(group.length / 2);
		return adding(adding(kept, group.slice(0, half)), group.slice(half));
	};
	const kept = adding([], changes);
	return { markdown: written(source, kept), applied: kept.length };
}
