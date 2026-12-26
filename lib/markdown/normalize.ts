import { readTree } from "./parse";
import { stringifyMdast } from "./serialize";

/** Round-trip through the canonical pipeline. */
export function normalizeMarkdown(markdown: string): string {
	return stringifyMdast(readTree(markdown));
}

export function isShownFormOf(shown: string, saved: string): boolean {
	return shown === saved || shown === normalizeMarkdown(saved);
}
