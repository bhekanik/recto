import type { Element, Root as HastRoot } from "hast";
import rehypeSanitize from "rehype-sanitize";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";

import { parseBody } from "@/lib/markdown";
import { htmlLineBreaks } from "./line-breaks";
import { EXPORT_SANITIZE_SCHEMA } from "./sanitize";

/** Origin against which root-relative URLs are absolutized for export. */
function appOrigin(): string {
	return typeof window !== "undefined"
		? window.location.origin
		: "https://recto.app";
}

/** Resolve every root-relative href/src to an absolute https URL (pitfall 2.1.4). */
function absolutizeUrls(origin: string) {
	return (tree: HastRoot) => {
		visit(tree, "element", (node: Element) => {
			const props = node.properties;
			if (!props) return;
			for (const attr of ["href", "src"] as const) {
				const value = props[attr];
				if (typeof value !== "string" || value.length === 0) continue;
				if (attr === "href" && value.startsWith("#")) continue;
				try {
					props[attr] = new URL(value, origin).href;
				} catch {
					// leave unresolvable values as-authored
				}
			}
		});
	};
}

function headingSlug(heading: Element): string {
	let text = "";
	visit(heading, "text", (node) => {
		text += node.value;
	});
	return text
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}\p{Pc}\s-]/gu, "")
		.replace(/\s/g, "-");
}

/** For a page of its own only: inside the app these ids could match Recto's. */
export function addHeadingIds(tree: HastRoot): void {
	const headings: Element[] = [];
	const taken = new Set<string>();
	visit(tree, "element", (node: Element) => {
		if (node.properties.id) taken.add(String(node.properties.id));
		else if (/^h[1-6]$/.test(node.tagName)) headings.push(node);
	});
	const repeats = new Map<string, number>();
	for (const heading of headings) {
		const slug = headingSlug(heading);
		if (!slug) continue;
		let repeat = repeats.get(slug) ?? 0;
		let id = repeat ? `${slug}-${repeat}` : slug;
		while (taken.has(id)) id = `${slug}-${++repeat}`;
		repeats.set(slug, repeat);
		taken.add(id);
		heading.properties.id = id;
	}
}

/**
 * The EXPORT html pipeline (blueprint 11 §6) — distinct from the in-app preview
 * pipeline. It targets foreign consumers (Word / Docs / Pages). A document can
 * hold another person's text (shares, imports), so the tree is sanitized after
 * URLs are absolutized. Frontmatter is stripped.
 */
const bodyProcessor = unified()
	.use(htmlLineBreaks)
	.use(remarkRehype, { allowDangerousHtml: false })
	.use(() => absolutizeUrls(appOrigin()))
	.use(rehypeSanitize, EXPORT_SANITIZE_SCHEMA);

export function exportBody(markdown: string): HastRoot {
	return bodyProcessor.runSync(parseBody(markdown));
}
