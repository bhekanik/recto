import { hasHeader } from "./frontmatter";
import { readTree } from "./parse";
import { stringifyMdast } from "./serialize";

/** Round-trip through the canonical pipeline. */
export function normalizeMarkdown(markdown: string): string {
	return stringifyMdast(readTree(markdown));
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
