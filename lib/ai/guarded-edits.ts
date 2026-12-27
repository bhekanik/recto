import type { Nodes } from "mdast";
import { visit } from "unist-util-visit";

import type { Edit } from "../markdown/cut-marks";
import { bodyOf, splitFrontmatter } from "../markdown/frontmatter";
import { headerOf as rawHeaderOf } from "../markdown/header";
import { harmlessWords } from "../markdown/kept-markup";
import { createMarkdownNormalizer } from "../markdown/normalize";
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
type OpenFence = { from: number; to: number };

const FENCE = /```|~~~/;
const OPENS_FENCE = /^(?:`{3,}|~{3,})/;
const CLOSES_TOP_LEVEL_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/;
const MAY_OPEN_A_HEADER = /^\uFEFF?\s*([-*_])[ \t]*(?:\1[ \t]*){2,}/;

type TargetSummary = {
	targets: Map<string, number>;
	addresses: Map<string, string>;
};

function targetsOf(markdown: string): TargetSummary {
	const root = bodyOf(readTree(markdown), markdown);
	const addresses = new Map<string, string>();
	visit(root, "definition", ({ identifier, url }) => {
		if (!addresses.has(identifier)) addresses.set(identifier, url);
	});
	const targets = new Map<string, number>();
	const count = (...target: (string | undefined)[]) => {
		const key = JSON.stringify(target);
		targets.set(key, (targets.get(key) ?? 0) + 1);
	};
	visit(root, (node) => {
		switch (node.type) {
			case "image":
			case "link":
				count(node.type, node.url);
				break;
			case "imageReference":
				count("image", addresses.get(node.identifier));
				break;
			case "linkReference":
				count("link", addresses.get(node.identifier));
				break;
			case "definition":
				count(node.type, node.identifier, node.url);
				break;
			case "footnoteDefinition":
				count(node.type, node.identifier);
				break;
			case "html":
				count(node.type, node.value);
				break;
		}
	});
	return { targets, addresses };
}

function keepsTargets(
	old: TargetSummary,
	known: TargetSummary,
	changed: string,
): boolean {
	const now = targetsOf(changed);
	for (const [target, count] of now.targets) {
		if (target.startsWith('["link"')) {
			if (!known.targets.has(target)) return false;
		} else if (count > (old.targets.get(target) ?? 0)) {
			return false;
		}
	}
	for (const [label, url] of now.addresses) {
		if ((known.addresses.get(label) ?? url) !== url) return false;
	}
	return true;
}

function isFenceClosed(
	markdown: string,
	lineStart: number,
	start: number,
	end: number,
	written: string,
	value: string,
): boolean {
	const opener = OPENS_FENCE.exec(written)?.[0];
	if (!opener) return true;
	const prefix = markdown.slice(lineStart, start);
	if (/^ {0,3}$/.test(prefix)) {
		const lastLineStart = written.lastIndexOf("\n");
		if (lastLineStart >= 0) {
			const closer = CLOSES_TOP_LEVEL_FENCE.exec(
				written.slice(lastLineStart + 1),
			)?.[1];
			if (closer && closer[0] === opener[0] && closer.length >= opener.length) {
				return true;
			}
		}
	}
	const containerPrefix = prefix.replace(/[^>\t ]/g, " ");
	const slice = markdown.slice(lineStart, end);
	const probe = slice.endsWith("\n")
		? `${slice}${containerPrefix}x`
		: `${slice}\n${containerPrefix}x`;
	let probedValue: string | undefined;
	visit(parseMarkdown(probe), "code", (node) => {
		if (probedValue === undefined) probedValue = node.value;
	});
	return probedValue === value;
}

function openFencesIn(markdown: string): OpenFence[] {
	if (!FENCE.test(markdown)) return [];
	const bom = markdown.startsWith("\uFEFF") ? 1 : 0;
	const open: OpenFence[] = [];
	visit(readTree(markdown), "code", ({ position, value }) => {
		const start = (position?.start.offset ?? 0) + bom;
		const end = (position?.end.offset ?? 0) + bom;
		const written = markdown.slice(start, end);
		const lineStart = markdown.lastIndexOf("\n", start - 1) + 1;
		if (!isFenceClosed(markdown, lineStart, start, end, written, value)) {
			open.push({ from: lineStart, to: end });
		}
	});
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
	const allowedStarts = new Set<number>();
	for (const fence of baseline) {
		const mapped = mapOffset(fence.from, applied);
		if (mapped !== null) allowedStarts.add(mapped);
	}
	return nowOpen.every((fence) => allowedStarts.has(fence.from));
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
		return addsNoHeader(old, now);
	}
	if (now.block === "") return false;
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
	if (old.block === "") return addsNoHeader(old, now);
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
	walk(readTree(markdown), "");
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
): Set<Change> {
	const root = bodyOf(readTree(candidate), candidate);
	const bom = candidate.startsWith("\uFEFF") ? 1 : 0;
	const addresses = new Map<string, string>();
	visit(root, "definition", ({ identifier, url }) => {
		if (!addresses.has(identifier)) addresses.set(identifier, url);
	});
	const counts = new Map<string, number>();
	const occurrences: { key: string; from: number; to: number }[] = [];
	const record = (key: string, from: number, to: number) => {
		counts.set(key, (counts.get(key) ?? 0) + 1);
		occurrences.push({ key, from, to });
	};
	visit(root, (node) => {
		const from = (node.position?.start.offset ?? 0) + bom;
		const to = (node.position?.end.offset ?? 0) + bom;
		switch (node.type) {
			case "image":
			case "link":
				record(JSON.stringify([node.type, node.url]), from, to);
				break;
			case "imageReference":
				record(
					JSON.stringify(["image", addresses.get(node.identifier)]),
					from,
					to,
				);
				break;
			case "linkReference":
				record(
					JSON.stringify(["link", addresses.get(node.identifier)]),
					from,
					to,
				);
				break;
			case "definition":
				record(
					JSON.stringify([node.type, node.identifier, node.url]),
					from,
					to,
				);
				break;
			case "footnoteDefinition":
				record(JSON.stringify([node.type, node.identifier]), from, to);
				break;
			case "html":
				record(JSON.stringify([node.type, node.value]), from, to);
				break;
		}
	});
	const badKeys = new Set<string>();
	for (const [key, count] of counts) {
		const isBad = key.startsWith('["link"')
			? !known.targets.has(key)
			: count > (known.targets.get(key) ?? 0);
		if (isBad) badKeys.add(key);
	}
	if (badKeys.size === 0) return new Set();
	const ascending = changes.toSorted((a, b) => a.from - b.from);
	const ranges: { from: number; to: number; change: Change }[] = [];
	let shift = 0;
	for (const change of ascending) {
		const from = change.from + shift;
		const to = from + change.insert.length;
		ranges.push({ from, to, change });
		shift += change.insert.length - (change.to - change.from);
	}
	const causes = new Set<Change>();
	for (const { key, from, to } of occurrences) {
		if (!badKeys.has(key)) continue;
		const hit = ranges.findLast((range) => range.from < to && from < range.to);
		if (hit) causes.add(hit.change);
	}
	return causes;
}

function causeOf(
	changes: readonly Change[],
	moved: number,
): Change | undefined {
	return changes.find((change) => change.from <= moved) ?? changes.at(-1);
}

function guardFor(source: string) {
	readTree(source);
	const knownWritten = targetsOf(source);
	const openFences = openFencesIn(source);
	const header = headerOf(source);
	const { frontmatter } = splitFrontmatter(source);
	const normalizeMarkdown = createMarkdownNormalizer();
	const shownSource = normalizeMarkdown(source);
	const shownHeader = headerOf(shownSource);
	const shownOpenFences = openFencesIn(shownSource);
	const knownShown = targetsOf(shownSource);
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
			if (!keepsTargets(targetsOf(draft), knownWritten, near)) return false;
			const localNormalizer = createMarkdownNormalizer();
			const shownDraft = localNormalizer(draft);
			const shownNear = localNormalizer(near);
			return keepsTargets(targetsOf(shownDraft), knownShown, shownNear);
		});
	};

	const keepsHeaderAlone = (candidate: string) => {
		if (header.block !== "" && candidate.startsWith(frontmatter)) return true;
		if (header.block === "" && !MAY_OPEN_A_HEADER.test(candidate)) return true;
		return asideFromTrees(
			() =>
				addsNoHeader(header, headerOf(candidate)) &&
				addsNoHeader(shownHeader, headerOf(normalizeMarkdown(candidate))),
		);
	};

	const alone = (edit: ResolvedEdit): Change | null => {
		const { from, to, replacement } = edit;
		if (source.slice(from, to) === replacement) return null;
		if (header.block === "") {
			const raw = source.slice(0, from) + replacement + source.slice(to);
			if (MAY_OPEN_A_HEADER.test(raw) && !addsNoHeader(header, headerOf(raw))) {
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
			if (now.block === "" || now.body !== header.body) return null;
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
				if (now.block === "" || expected.body !== header.body) return false;
				const bodyChanges = changes.filter(({ isHeader }) => !isHeader);
				const expectedBody = written(source, bodyChanges).slice(
					frontmatter.length,
				);
				if (now.body !== expectedBody) return false;
			}
			if (now.block !== expected.block) return false;
			if (header.block === "" && now.isOpened && !header.isOpened) return false;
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
			: new Set<Change>();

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
	for (let bad = badTargetsIn(standing); bad.size > 0; ) {
		standing = standing.filter((change) => !bad.has(change));
		bad = badTargetsIn(standing);
	}
	if (standing.length > 0 && movedBy(standing) === null && together(standing)) {
		return { markdown: written(source, standing), applied: standing.length };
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

export function isSafeReviewAccept(ownerBase: string, merged: string): boolean {
	if (merged === ownerBase) return true;
	return asideFromTrees(() => {
		readTree(ownerBase);
		const knownWritten = targetsOf(ownerBase);
		const openWritten = openFencesIn(ownerBase);
		const edits = textEdits(ownerBase, merged);
		if (!keepsValidFrontmatter(ownerBase, merged, edits)) return false;
		if (!keepsClosedFences(ownerBase, merged, openWritten, edits)) return false;
		if (!keepsTargets(knownWritten, knownWritten, merged)) return false;

		const normalizeMarkdown = createMarkdownNormalizer();
		const shownBase = normalizeMarkdown(ownerBase);
		const knownShown = targetsOf(shownBase);
		const openShown = openFencesIn(shownBase);
		const shownMerged = normalizeMarkdown(merged);
		if (!keepsValidNormalizedFrontmatter(shownBase, shownMerged)) return false;
		if (!keepsClosedFences(shownBase, shownMerged, openShown)) return false;
		return keepsTargets(knownShown, knownShown, shownMerged);
	});
}
