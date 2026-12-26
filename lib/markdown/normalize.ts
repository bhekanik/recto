import { readTree } from "./parse";
import { stringifyMdast } from "./serialize";

/** Round-trip through the canonical pipeline. */
export function normalizeMarkdown(markdown: string): string {
	return stringifyMdast(readTree(markdown));
}

let latest: { saved: string; shown: string } | null = null;

export function isShownFormOf(shown: string, saved: string): boolean {
	if (shown === saved) return true;
	if (latest?.saved !== saved)
		latest = { saved, shown: normalizeMarkdown(saved) };
	return shown === latest.shown;
}
