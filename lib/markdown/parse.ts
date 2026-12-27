import type { Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const bodyParser = unified().use(remarkParse).use(remarkGfm).freeze();
const parser = bodyParser().use(remarkFrontmatter, ["yaml"]);

export function parseWithoutHeader(markdown: string): Root {
	return bodyParser.parse(markdown);
}

/** Parse canonical Markdown into remark MDAST. */
export function parseMarkdown(markdown: string): Root {
	const root = parser.parse(markdown);
	const isUnclosed =
		/^\uFEFF?---[ \t]*(?:\r\n?|\n|$)/.test(markdown) &&
		root.children[0]?.type !== "yaml";
	return isUnclosed ? parseWithoutHeader(markdown) : root;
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
