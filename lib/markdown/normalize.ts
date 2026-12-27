import type { Root } from "mdast";

import {
	blockStarts,
	changedPassages,
	type KnownText,
} from "./changed-passage";
import { hasHeader } from "./frontmatter";
import { readTree } from "./parse";
import { stringifyMdast, writeBeforeNext } from "./serialize";

let normal: KnownText | null = null;

function writeChange(
	known: KnownText,
	markdown: string,
	{ children }: Readonly<Root>,
	starts: readonly number[],
): string | null {
	for (const { from, to, isLast } of changedPassages(known, markdown)) {
		if (from === 0 && isLast) return null;
		const first = from === 0 ? 0 : starts.indexOf(from);
		const end = isLast ? starts.length : starts.indexOf(to);
		if (first < 0 || end < 0) continue;
		const changed = children.slice(first, end);
		return isLast
			? markdown.slice(0, from) +
					stringifyMdast({ type: "root", children: changed })
			: markdown.slice(0, from) + writeBeforeNext(changed) + markdown.slice(to);
	}
	return null;
}

/** Round-trip through the canonical pipeline. */
export function normalizeMarkdown(markdown: string): string {
	const root = readTree(markdown);
	if (normal?.markdown === markdown) return markdown;
	const starts = blockStarts(root);
	const written =
		(normal && writeChange(normal, markdown, root, starts)) ??
		stringifyMdast(root);
	if (written === markdown) normal = { markdown, starts };
	return written;
}

const RULE = String.raw`(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})(?=[\r\n]|$)`;
const RULE_AFTER_RULE = new RegExp(
	String.raw`^(?:\s|&[^;\s]+;)*${RULE}[\s\S]*[\r\n][ \t]*${RULE}`,
);

export function startsHeader(old: string, written: string): boolean {
	if (!RULE_AFTER_RULE.test(written)) return false;
	return hasHeader(written)
		? !hasHeader(old)
		: hasHeader(normalizeMarkdown(written));
}

let latest: { saved: string; shown: string } | null = null;

export function isShownFormOf(shown: string, saved: string): boolean {
	if (shown === saved) return true;
	if (latest?.saved !== saved)
		latest = { saved, shown: normalizeMarkdown(saved) };
	return shown === latest.shown;
}
