import type { Root } from "mdast";
import { visit } from "unist-util-visit";

import { parseBody } from "./frontmatter";

/** Count prose words from MDAST text nodes (excludes syntax). */
export function countWordsFromMdast(mdast: Root): number {
	const texts: string[] = [];
	visit(mdast, "text", (node) => {
		texts.push(node.value);
	});
	return countWordsFromPlainText(texts.join(" "));
}

/** Count words from a Markdown string via the canonical pipeline. */
export function countWords(markdownOrMdast: string | Root): number {
	if (typeof markdownOrMdast === "string") {
		if (markdownOrMdast.trim() === "") return 0;
		return countWordsFromMdast(parseBody(markdownOrMdast));
	}
	return countWordsFromMdast(markdownOrMdast);
}

/** Count words in plain text — collapses whitespace, ignores empty tokens. */
export function countWordsFromPlainText(text: string): number {
	const trimmed = text.trim();
	if (trimmed === "") return 0;
	return trimmed.split(/\s+/).filter(Boolean).length;
}
