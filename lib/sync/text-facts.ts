import {
	countWords,
	deriveTitleFromMdast,
	parseMarkdown,
	splitFrontmatter,
} from "@/lib/markdown";

export type TextFacts = { wordCount: number; title: string };

let latest: { markdown: string; facts: TextFacts } | null = null;

export function readTextFacts(markdown: string): TextFacts {
	if (latest?.markdown === markdown) return latest.facts;
	const mdast = parseMarkdown(markdown);
	const [first] = mdast.children;
	const frontmatterTitle =
		first?.type === "yaml"
			? splitFrontmatter(`---\n${first.value}\n---\n`).meta.title.trim()
			: "";
	const facts = {
		wordCount: countWords(mdast),
		title: frontmatterTitle || deriveTitleFromMdast(mdast),
	};
	latest = { markdown, facts };
	return facts;
}
