import type { Nodes } from "mdast";

import { rangeOf } from "@/lib/markdown/cut-marks";
import { bodyOf } from "@/lib/markdown/frontmatter";
import { readTree } from "@/lib/markdown/parse";
import { rangeFinder } from "@/lib/markdown/same-range";
import {
	isBareLink,
	readVisible,
	unitsOf,
	type VisibleText,
} from "@/lib/markdown/visible-text";

type Range = { from: number; to: number };

function partsAt(text: string, sentinel: string): string[] | null {
	const code = sentinel.charCodeAt(0).toString(16).toUpperCase();
	const parts = text.split(new RegExp(`${sentinel}|&#x${code};`));
	return parts.length === 2 ? parts : null;
}

const isPadding = (character: string | undefined): boolean =>
	character === " " || character === "-";

/**
 * The caret as a UTF-16 offset into the canonical Markdown, for surfaces
 * whose own positions are not Markdown offsets (ProseMirror's tree, or a
 * CodeMirror buffer that canonicalisation may still reshape). A private-use
 * character that the draft does not hold is written at the caret in a
 * throwaway copy, the copy is turned into canonical Markdown, and the
 * character is found again. It never touches the live document.
 *
 * The sentinel's place as an offset into `markdown`, or null if lost. In a
 * table the sentinel can widen its column, so `marked` may hold more padding
 * than `markdown`: everything else is counted, then the padding at the caret.
 * The sentinel can also change how the character before it is written, so the
 * result is never inside an entity or an escape of `markdown`.
 */
export function caretOffsetIn(
	marked: string,
	sentinel: string,
	markdown: string,
): number | null {
	const [before, after] = partsAt(marked, sentinel) ?? [];
	if (before === undefined || after === undefined) return null;
	const plain = before + sentinel + after;
	const place = { from: before.length, to: before.length };
	const found = markdown.startsWith(before + after.slice(0, 1))
		? place
		: rangeFinder(before + after, markdown)(place);
	return afterCharacter(
		markdown,
		found?.from ??
			endOfCharacterBefore(
				visibleIn(plain).text,
				sentinel,
				visibleIn(markdown),
			) ??
			placeByCount(before, markdown),
	);
}

type Written = Range & { units: () => ReturnType<typeof unitsOf> };

/** The pieces of text of `markdown` that hold `offset` or end at it. */
function textAt(markdown: string, offset: number): Written[] {
	const walk = (node: Nodes, isInBareLink: boolean): Written[] => {
		const { from, to } = rangeOf(node);
		if (offset < from || to < offset) return [];
		if (node.type === "break")
			return [
				{ from, to, units: () => [{ text: " ", from: 0, to: to - from }] },
			];
		if (["text", "inlineCode", "code"].includes(node.type) && "value" in node) {
			const source = markdown.slice(from, to);
			return [{ from, to, units: () => unitsOf(node, source, isInBareLink) }];
		}
		if (!("children" in node)) return [];
		const isBare = isBareLink(node, markdown.slice(from, from + 1));
		return node.children.flatMap((child) => walk(child, isBare));
	};
	const { children } = bodyOf(readTree(markdown), markdown);
	return children.flatMap((child) => walk(child, false));
}

/** `offset`, moved to the end of the entity or escape of `markdown` it is in. */
function afterCharacter(markdown: string, offset: number): number {
	const inside = textAt(markdown, offset).find(
		({ from, to }) => from < offset && offset < to,
	);
	const split = inside
		?.units()
		.find(
			(unit) =>
				inside.from + unit.from < offset && offset < inside.from + unit.to,
		);
	return inside && split ? inside.from + split.to : offset;
}

function visibleIn(markdown: string): VisibleText {
	const body = bodyOf(readTree(markdown), markdown);
	return readVisible(markdown, markdown, body);
}

function endOfCharacterBefore(
	marked: string,
	sentinel: string,
	{ text, places }: VisibleText,
): number | null {
	const [before = ""] = marked.split(sentinel);
	if (!text.startsWith(before) || !/\S$/.test(before)) return null;
	return places[before.length - 1]?.to ?? null;
}

function placeByCount(before: string, markdown: string): number {
	let written = 0;
	let padding = 0;
	for (const character of before) {
		if (isPadding(character)) padding += 1;
		else {
			written += character.length;
			padding = 0;
		}
	}
	let offset = 0;
	while (written > 0 && offset < markdown.length) {
		if (!isPadding(markdown[offset])) written -= 1;
		offset += 1;
	}
	while (padding > 0 && isPadding(markdown[offset])) {
		padding -= 1;
		offset += 1;
	}
	return offset;
}

/**
 * The caret at `offset` of `typed` as an offset into its canonical Markdown.
 * Null when it is not at a character, or has no certain twin.
 */
export function caretInCanonical(
	typed: string,
	offset: number,
	canonical: string,
): number | null {
	if (textAt(typed, offset).length === 0) return null;
	const place = { from: offset, to: offset };
	const found = rangeFinder(typed, canonical)(place);
	return found && afterCharacter(canonical, found.from);
}

export function sentinelsFor(markdown: string): [string, string] | null {
	const free: string[] = [];
	for (let code = 0xe000; code <= 0xf8ff && free.length < 2; code++) {
		const character = String.fromCharCode(code);
		const entity = `&#(?:x0*${code.toString(16)}|0*${code});`;
		const isTaken = new RegExp(`${character}|${entity}`, "i").test(markdown);
		if (!isTaken) free.push(character);
	}
	const [open, close] = free;
	return open && close ? [open, close] : null;
}

export function rangeBetween(
	marked: string,
	[open, close]: readonly [string, string],
	markdown: string,
): Range | null {
	const [before, rest] = partsAt(marked, open) ?? [];
	const [selected, after] = partsAt(rest ?? "", close) ?? [];
	if (before === undefined || selected === undefined) return null;
	return rangeFinder(
		before + selected + after,
		markdown,
	)({
		from: before.length,
		to: before.length + selected.length,
	});
}
