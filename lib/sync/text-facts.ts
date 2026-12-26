import {
	countWords,
	deriveTitleFromMarkdown,
	deriveTitleFromMdast,
	splitFrontmatter,
} from "@/lib/markdown";
import { bodyOf, proseOf } from "@/lib/markdown/frontmatter";
import { readTree } from "@/lib/markdown/parse";

export type TextFacts = { wordCount: number; title: string };

let latest: { markdown: string; facts: TextFacts } | null = null;

export function readTextFacts(markdown: string): TextFacts {
	if (latest?.markdown === markdown) return latest.facts;
	const mdast = readTree(markdown);
	const [first] = mdast.children;
	const frontmatterTitle =
		first?.type === "yaml"
			? splitFrontmatter(`---\n${first.value}\n---\n`).meta.title.trim()
			: "";
	const startsWithSpace = /^\s+---/.test(markdown);
	const facts = {
		wordCount: countWords(bodyOf(mdast, markdown)),
		title:
			frontmatterTitle ||
			(startsWithSpace
				? deriveTitleFromMarkdown(markdown)
				: deriveTitleFromMdast(proseOf(mdast, markdown))),
	};
	latest = { markdown, facts };
	return facts;
}
