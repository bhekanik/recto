import rehypeStringify from "rehype-stringify";
import { unified } from "unified";

import { type DocumentMeta, splitFrontmatter } from "@/lib/markdown";
import { normalizeLangTag } from "@/lib/proofing/variety";
import { addHeadingIds, exportBody } from "./body";

const stringifier = unified().use(rehypeStringify);

const EXPORT_STYLE = `
  :root { color-scheme: light; }
  body {
    font-family: "Source Serif 4", Georgia, "Times New Roman", serif;
    font-size: 17px; line-height: 1.65; color: #1a1a1a;
    max-width: 42rem; margin: 2.5rem auto; padding: 0 1.25rem;
  }
  h1,h2,h3,h4,h5,h6 { line-height: 1.25; margin: 1.6em 0 0.5em; font-weight: 600; }
  h1 { font-size: 1.8rem; } h2 { font-size: 1.5rem; } h3 { font-size: 1.3rem; }
  p, ul, ol, blockquote, pre, table { margin: 0 0 1em; }
  a { color: #007a38; text-decoration: underline; }
  code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 0.9em;
    background: #f3f3f3; padding: 0.1em 0.35em; border-radius: 3px; }
  pre { background: #f6f6f6; padding: 1rem; border-radius: 6px; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  blockquote { border-left: 3px solid #ccc; padding-left: 1rem; color: #555; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #ddd; padding: 0.4em 0.6em; }
  th { background: #f3f3f3; }
  img { max-width: 100%; }
  hr { border: none; border-top: 1px solid #ddd; margin: 2rem 0; }
  .recto-subtitle { font-size: 1.2rem; color: #555; margin: -0.4em 0 0; }
  .recto-doc-header h1 { margin-top: 0; }
  .recto-doc-header hr { margin: 1.2rem 0 2rem; }
`;

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function wrapSelfContainedHtml(
	body: string,
	title: string,
	lang: string,
): string {
	return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${EXPORT_STYLE}</style>
</head>
<body>
${body}
</body>
</html>`;
}

/** Rendered title/subtitle header (frontmatter is stripped from the body). */
function renderExportHeader(meta: DocumentMeta): string {
	const title = meta.title.trim();
	const subtitle = meta.subtitle.trim();
	if (!title && !subtitle) return "";
	const parts: string[] = ['<header class="recto-doc-header">'];
	if (title) parts.push(`<h1>${escapeHtml(title)}</h1>`);
	if (subtitle)
		parts.push(`<p class="recto-subtitle">${escapeHtml(subtitle)}</p>`);
	parts.push("<hr>", "</header>");
	return parts.join("\n");
}

/** Self-contained export HTML from canonical Markdown (shared by copy + .html export). */
export function generateExportHtml(markdown: string, title: string): string {
	const { meta } = splitFrontmatter(markdown);
	const header = renderExportHeader(meta);
	const tree = exportBody(markdown);
	addHeadingIds(tree);
	const body = stringifier.stringify(tree);
	const docTitle = meta.title.trim() || title;
	const lang = normalizeLangTag(meta.lang, "en");
	return wrapSelfContainedHtml(
		`${header}${header ? "\n" : ""}${body}`,
		docTitle,
		lang,
	);
}
