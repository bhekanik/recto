import { parseBody } from "@/lib/markdown/frontmatter";
import { extractOutlineFromMdast } from "./extract";

/**
 * The Markdown of the section holding `offset`: from the nearest heading at or
 * before it to the next heading of the same or a higher level, so nested
 * subsections stay with their parent. Before the first heading it is the text
 * up to that heading, minus frontmatter. `offset` indexes the string passed in.
 */
export function sectionAtOffset(markdown: string, offset: number): string {
	const root = parseBody(markdown);
	const bodyStart = root.children[0]?.position?.start.offset ?? markdown.length;
	const headings = extractOutlineFromMdast(root);
	const current = headings.findLast((heading) => heading.offset <= offset);
	const next = current
		? headings.find(
				(heading) =>
					heading.offset > current.offset && heading.depth <= current.depth,
			)
		: headings[0];
	return markdown
		.slice(current?.offset ?? bodyStart, next?.offset ?? markdown.length)
		.trim();
}
