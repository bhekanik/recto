import type { Root } from "mdast";

import {
	blockStarts,
	changedPassages,
	type KnownText,
} from "./changed-passage";
import { readTree } from "./parse";
import { stringifyMdast, writeBeforeNext } from "./serialize";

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

export function createMarkdownNormalizer() {
	let normal: KnownText | null = null;
	return (markdown: string): string => {
		const root = readTree(markdown);
		if (normal?.markdown === markdown) return markdown;
		const starts = blockStarts(root);
		const written =
			(normal && writeChange(normal, markdown, root, starts)) ??
			stringifyMdast(root);
		if (written === markdown) normal = { markdown, starts };
		return written;
	};
}

/** Round-trip through the canonical pipeline. */
export const normalizeMarkdown = createMarkdownNormalizer();

let latest: { saved: string; shown: string } | null = null;

export function isShownFormOf(shown: string, saved: string): boolean {
	if (shown === saved) return true;
	if (latest?.saved !== saved)
		latest = { saved, shown: normalizeMarkdown(saved) };
	return shown === latest.shown;
}
