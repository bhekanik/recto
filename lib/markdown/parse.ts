import type { Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified()
	.use(remarkParse)
	.use(remarkGfm)
	.use(remarkFrontmatter, ["yaml"]);

/** Parse canonical Markdown into remark MDAST. */
export function parseMarkdown(markdown: string): Root {
	return parser.parse(markdown) as Root;
}

let latest: { markdown: string; root: Root }[] = [];

export function knownTree(markdown: string): Readonly<Root> | undefined {
	return latest.find((tree) => tree.markdown === markdown)?.root;
}

export function readTree(markdown: string): Readonly<Root> {
	const root = knownTree(markdown) ?? parseMarkdown(markdown);
	const others = latest.filter((tree) => tree.markdown !== markdown);
	latest = [{ markdown, root }, ...others].slice(0, 2);
	return root;
}

/** Runs `work`, whose own small texts do not take the place of the kept trees. */
export function asideFromTrees<T>(work: () => T): T {
	const kept = latest;
	try {
		return work();
	} finally {
		latest = kept;
	}
}
