import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import { parseBody } from "@/lib/markdown/frontmatter";

const sanitizeSchema = {
	...defaultSchema,
	clobber: [],
	tagNames: [...(defaultSchema.tagNames ?? []), "br"],
};

const previewProcessor = unified()
	.use(remarkRehype, { allowDangerousHtml: true })
	.use(rehypeSanitize, sanitizeSchema)
	.use(rehypeStringify);

/** Render canonical MDAST to sanitized HTML for preview mode. */
export function renderPreviewHtml(markdown: string): string {
	const tree = parseBody(markdown);
	const hast = previewProcessor.runSync(tree);
	return previewProcessor.stringify(hast);
}
