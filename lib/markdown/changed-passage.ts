import type { Root } from "mdast";

import { hasOpenHeader, headerOf } from "./header";

export type KnownText = {
	markdown: string;
	starts: readonly number[];
};

export type ChangedPassage = {
	from: number;
	to: number;
	before: number;
	after: number;
	isLast: boolean;
};

const OPENS_NEW_BLOCK = /^(?:[\p{L}"'“‘«(_#]|\[[^^]|\*\S)/u;

export const NEXT_BLOCK = "x";

export function blockStarts(root: Readonly<Root>): number[] {
	return root.children.map(({ position }) => position?.start.offset ?? 0);
}

function startsAfterBlankLine(markdown: string, at: number): boolean {
	if (markdown[at - 1] !== "\n") return false;
	const lineEnd = markdown[at - 2] === "\r" ? at - 3 : at - 2;
	return markdown[lineEnd] === "\n";
}

function isBoundary(markdown: string, at: number): boolean {
	return (
		startsAfterBlankLine(markdown, at) &&
		OPENS_NEW_BLOCK.test(markdown.slice(at, at + 2))
	);
}

function sharedStart(a: string, b: string): number {
	const end = Math.min(a.length, b.length);
	let at = 0;
	while (at < end && a.charCodeAt(at) === b.charCodeAt(at)) at += 1;
	return at;
}

function sharedEnd(a: string, b: string, limit: number): number {
	let size = 0;
	while (
		size < limit &&
		a.charCodeAt(a.length - 1 - size) === b.charCodeAt(b.length - 1 - size)
	)
		size += 1;
	return size;
}

function canReadInPassages(markdown: string): boolean {
	return !markdown.startsWith("\uFEFF") && !hasOpenHeader(markdown);
}

function needsOtherText(before: string, after: string, whole: string): boolean {
	if (before.includes("]:") || after.includes("]:")) return true;
	return after.includes("[") && whole.includes("]:");
}

export function differsSharply(a: number, b: number): boolean {
	const delta = Math.abs(a - b);
	return delta > 4096 && delta > Math.min(a, b) >>> 1;
}

export function* changedPassages(
	{ markdown: old, starts }: KnownText,
	markdown: string,
): Generator<ChangedPassage> {
	if (!canReadInPassages(old) || !canReadInPassages(markdown)) return;
	const same = sharedStart(old, markdown);
	const shorter = Math.min(old.length, markdown.length);
	const sameEnd = sharedEnd(old, markdown, shorter - same);
	if (same === 0 && sameEnd === 0) return;
	const before = Math.max(
		0,
		starts.findLastIndex((at) => at + 2 <= same && isBoundary(old, at)),
	);
	const from = before === 0 ? 0 : (starts[before] ?? 0);
	const headerEnd = from === 0 ? headerOf(markdown).length : 0;
	const shift = markdown.length - old.length;
	const firstAfter = starts.findIndex((at) => at >= old.length - sameEnd);
	let after = firstAfter < 0 ? starts.length : firstAfter;
	for (let step = 1; ; step *= 8) {
		const next = starts.findIndex(
			(at, index) =>
				index >= after &&
				at + shift >= headerEnd &&
				isBoundary(old, at) &&
				isBoundary(markdown, at + shift),
		);
		const isLast = next < 0;
		if (from === 0 && isLast) return;
		after = isLast ? starts.length : next;
		const oldTo = isLast ? old.length : (starts[after] ?? 0);
		const to = isLast ? markdown.length : oldTo + shift;
		if (needsOtherText(old.slice(from, oldTo), markdown.slice(from, to), old))
			return;
		yield { from, to, before, after, isLast };
		if (isLast) return;
		after += step;
	}
}
