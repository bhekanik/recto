import type {
	Link,
	LinkReference,
	Paragraph as MdastParagraph,
	Root as MdastRoot,
	PhrasingContent,
	RootContent,
} from "mdast";
import type { RemarkDocxPlugin } from "remark-docx";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";

import { stripFlagsFromMdast } from "../markdown/flags";
import { parseBody, splitFrontmatter } from "../markdown/frontmatter";
import { htmlLineBreaks } from "./line-breaks";
import { isSafeLinkUrl } from "./sanitize";

/**
 * The `.docx` renderer, shared by the browser (`lib/export/docx.ts`) and the
 * Convex Node action (`convex/export.ts`) so a Word file downloaded from the
 * web and one produced for a native client are byte-for-byte the same document
 * (plan 023 §4.1(6)).
 *
 * Nothing here may touch `window`, `document`, `Blob`, toasts or React: the
 * Convex bundler pulls this file into a server bundle. Relative imports only —
 * the `@/` alias is a Next/vitest concern the Convex bundler does not resolve.
 */

export const DOCX_MIME_TYPE =
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Origin used when a document's own links/images are root-relative. */
export const DEFAULT_EXPORT_ORIGIN = "https://recto.app";

function absolutize(url: string, origin: string): string {
	try {
		return new URL(url, origin).href;
	} catch {
		return url;
	}
}

/** Word has no link inside a link, so an image in one leaves its text. */
function imagesToText(link: Link | LinkReference): void {
	visit(link, (node, index, parent) => {
		if (parent === undefined || index === undefined) return;
		if (node.type !== "image" && node.type !== "imageReference") return;
		const value = node.alt?.trim() || "Image";
		parent.children[index] = { type: "text", value };
	});
}

/**
 * v1 image posture: remark-docx only embeds images via its fetch-based image
 * plugin, which drops any image that fails to load (e.g. CORS on storage
 * URLs). Instead of embedding, rewrite each image into a hyperlink carrying
 * the alt text and the absolute URL, so the pointer survives into Word
 * (plan 020 scope; blueprint 11 §10 records the limitation).
 */
function imagesToLinks(origin: string) {
	return (tree: MdastRoot) => {
		const defined = new Map<string, string>();
		visit(tree, "definition", (node) => {
			if (!defined.has(node.identifier)) defined.set(node.identifier, node.url);
		});
		visit(tree, (node, index, parent) => {
			if (node.type === "link" || node.type === "linkReference") {
				imagesToText(node);
				return SKIP;
			}
			if (parent === undefined || index === undefined) return;
			if (node.type !== "image" && node.type !== "imageReference") return;
			const source =
				node.type === "image" ? node.url : defined.get(node.identifier);
			if (source === undefined) return;
			const url = absolutize(source, origin);
			parent.children[index] = {
				type: "link",
				url,
				children: [{ type: "text", value: node.alt?.trim() || url }],
			};
		});
	};
}

/** Resolve root-relative link hrefs to absolute https URLs (pitfall 2.1.4). */
function absolutizeLinkUrls(origin: string) {
	return (tree: MdastRoot) => {
		visit(tree, (node) => {
			if (node.type !== "link" && node.type !== "definition") return;
			if (node.url.startsWith("#")) return; // in-document anchor
			node.url = absolutize(node.url, origin);
		});
	};
}

function unwrapUnsafeLinks(origin: string) {
	return (tree: MdastRoot) => {
		const defined = new Set<string>();
		const unsafe = new Set<string>();
		visit(tree, "definition", (node) => {
			if (defined.has(node.identifier)) return;
			defined.add(node.identifier);
			if (!isSafeLinkUrl(node.url, origin)) unsafe.add(node.identifier);
		});
		visit(tree, (node, index, parent) => {
			if (!parent || index === undefined) return;
			const drop =
				(node.type === "link" && !isSafeLinkUrl(node.url, origin)) ||
				(node.type === "linkReference" && unsafe.has(node.identifier));
			if (!drop) return;
			parent.children.splice(index, 1, ...node.children);
			return index;
		});
	};
}

const NOT_IN_XML =
	/[^\t\n\r\u{20}-\u{d7ff}\u{e000}-\u{fffd}\u{10000}-\u{10ffff}]/gu;

function xmlText(text: string): string {
	return text.replaceAll("\v", "\n").replace(NOT_IN_XML, "");
}

function keepXmlText() {
	return (tree: MdastRoot) => {
		visit(tree, (node, index, parent) => {
			if (node.type === "code") node.value = xmlText(node.value);
			if (
				node.type !== "text" &&
				node.type !== "inlineCode" &&
				node.type !== "html"
			)
				return;
			if (parent === undefined || index === undefined) return;
			const pieces = node.value
				.split("\v")
				.flatMap((line, at): PhrasingContent[] => {
					const piece = { ...node, value: xmlText(line) };
					return at === 0 ? [piece] : [{ type: "break" }, piece];
				});
			parent.children.splice(index, 1, ...pieces);
			return index + pieces.length;
		});
	};
}

const DEEPEST_WORD_LEVEL = 5;

/** remark-docx defines six list levels, so a deeper list goes on the sixth. */
const keepListsInWordLevels: RemarkDocxPlugin = async () => ({
	list: (node, ctx) => {
		if (!ctx.list || ctx.list.level < DEEPEST_WORD_LEVEL) return null;
		const list = { ...ctx.list, level: DEEPEST_WORD_LEVEL - 1 };
		return ctx.render([node], { ...ctx, list });
	},
});

const INDENT_STEP = 400;

const codeInWordParagraphs: RemarkDocxPlugin = async ({ root }) => {
	const { Paragraph, ShadingType, Tab, TextRun } = await import("docx");
	const opensListItem = new WeakSet<object>();
	visit(root, "listItem", ({ children: [first] }) => {
		if (first?.type === "code") opensListItem.add(first);
	});
	return {
		code: (node, { list, quote }) => {
			const quoted = quote === undefined ? 0 : quote + 1;
			const left = INDENT_STEP * (1 + quoted + (list?.level ?? 0));
			const marker =
				list && opensListItem.has(node)
					? {
							level: list.level,
							reference:
								list.meta.type === "ordered" ? list.meta.reference : "bullet",
						}
					: undefined;
			return new Paragraph({
				numbering: marker,
				indent: marker ? undefined : { left },
				shading: { type: ShadingType.CLEAR, color: "auto", fill: "F2F2F2" },
				children: node.value.split(/\r\n|\r|\n/).map(
					(line, at) =>
						new TextRun({
							font: "Courier New",
							break: at === 0 ? undefined : 1,
							children: line
								.split("\t")
								.flatMap((text, column) =>
									column === 0 ? [text] : [new Tab(), text],
								),
						}),
				),
			});
		},
	};
};

const SUBTITLE_STYLE = {
	paragraphStyles: [
		{
			id: "Subtitle",
			name: "Subtitle",
			basedOn: "Normal",
			next: "Normal",
			quickFormat: true,
			run: { size: 28, color: "555555" },
			paragraph: { spacing: { after: 120 } },
		},
	],
};

function headerLines(text: string): PhrasingContent[] {
	return text
		.split(/\r\n|\r|\n/)
		.flatMap((line, at): PhrasingContent[] =>
			at === 0
				? [{ type: "text", value: line }]
				: [{ type: "break" }, { type: "text", value: line }],
		);
}

function styleSubtitleParagraphs(
	subtitleNodes: WeakSet<object>,
	subtitleText: string,
): RemarkDocxPlugin {
	return async () => {
		const { Paragraph, TextRun } = await import("docx");
		return {
			paragraph: (node) => {
				if (!subtitleNodes.has(node)) return null;
				return new Paragraph({
					style: "Subtitle",
					children: subtitleText.split(/\r\n|\r|\n/).map(
						(line, at) =>
							new TextRun({
								text: line,
								break: at === 0 ? undefined : 1,
							}),
					),
				});
			},
		};
	};
}

/**
 * Compile canonical Markdown to `.docx` bytes — real OOXML (footnotes, GFM
 * table alignment, task lists) straight from the MDAST, no HTML round-trip.
 * remark-docx is dynamically imported so it stays out of the web's main bundle.
 *
 * `fallbackTitle` is used only when the document's frontmatter carries no
 * title; frontmatter wins because it is what the writer typed.
 */
export async function renderDocx(
	markdown: string,
	fallbackTitle: string,
	origin: string = DEFAULT_EXPORT_ORIGIN,
): Promise<ArrayBuffer> {
	const { default: remarkDocx } = await import("remark-docx");
	const { meta } = splitFrontmatter(markdown);
	const headerTitle = xmlText(meta.title).trim();
	const headerSubtitle = xmlText(meta.subtitle).trim();
	const docTitle = headerTitle || xmlText(fallbackTitle).trim();
	const subtitleNodes = new WeakSet<object>();
	const header: RootContent[] = [];
	if (headerTitle) {
		header.push({
			type: "heading",
			depth: 1,
			children: headerLines(headerTitle),
		});
	}
	if (headerSubtitle) {
		const subtitleNode: MdastParagraph = {
			type: "paragraph",
			children: headerLines(headerSubtitle),
		};
		subtitleNodes.add(subtitleNode);
		header.push(subtitleNode);
	}
	if (header.length > 0) {
		header.push({ type: "thematicBreak" });
	}
	const plugins: RemarkDocxPlugin[] = [
		keepListsInWordLevels,
		codeInWordParagraphs,
	];
	if (headerSubtitle) {
		plugins.push(styleSubtitleParagraphs(subtitleNodes, headerSubtitle));
	}
	const processor = unified()
		// remark-docx prints raw HTML as text; a writing flag is not prose.
		.use(() => stripFlagsFromMdast)
		.use(htmlLineBreaks)
		.use(() => imagesToLinks(origin))
		.use(() => absolutizeLinkUrls(origin))
		.use(() => unwrapUnsafeLinks(origin))
		.use(keepXmlText)
		// The dialect's `---` is a horizontal rule, not a page break.
		.use(remarkDocx, {
			title: docTitle || undefined,
			description: headerSubtitle || undefined,
			styles: headerSubtitle ? SUBTITLE_STYLE : undefined,
			thematicBreak: "line",
			plugins,
		});
	const tree = parseBody(markdown);
	await processor.run(tree);
	const output =
		header.length > 0
			? { ...tree, children: [...header, ...tree.children] }
			: tree;
	return await processor.stringify(output);
}
