import { describe, expect, it } from "vitest";

import { diffLines } from "@/lib/history/diff";
import { renderPreviewHtml } from "@/lib/preview/render";
import { emailInboxModel, generateEmailHtml } from "./email";
import { safeFilename } from "./file";
import { generateExportHtml } from "./html";

describe("safeFilename", () => {
	it("strips illegal characters and caps length", () => {
		expect(safeFilename('a/b:c*?"<>|d')).toBe("a-b-c------d");
		expect(safeFilename("  spaced  out  ")).toBe("spaced out");
		expect(safeFilename("")).toBe("untitled");
		expect(safeFilename("x".repeat(200)).length).toBe(120);
	});
});

describe("generateExportHtml", () => {
	it("renders the frontmatter title/subtitle as a document header", () => {
		const md =
			"---\ntitle: Secret\nsubtitle: A subtitle\n---\n\n# Heading\n\nA **paragraph**.\n";
		const html = generateExportHtml(md, "My Doc");
		expect(html).toContain("<!doctype html>");
		expect(html).toContain("<style>");
		// The document title comes from frontmatter; the arg is only a fallback.
		expect(html).toContain("<title>Secret</title>");
		expect(html).toContain('<header class="recto-doc-header">');
		expect(html).toContain("<h1>Secret</h1>");
		expect(html).toContain("A subtitle");
		expect(html).toContain("<strong>paragraph</strong>");
		// The raw YAML block never leaks as text into the body.
		expect(html).not.toContain("title: Secret");
	});

	it("keeps an opening passage between two rules, as Preview does", () => {
		const md = "---\n\nNote: buy milk\n\n---\n\nBody.\n";
		const shown = "<hr>\n<p>Note: buy milk</p>\n<hr>";
		const html = generateExportHtml(md, "My Doc");
		expect(html).toContain(shown);
		expect(html).toContain("<title>My Doc</title>");
		expect(renderPreviewHtml(md)).toContain(shown);
		expect(generateEmailHtml(md)).toContain("Note: buy milk");
	});

	it("falls back to the passed title and emits no header without frontmatter", () => {
		const html = generateExportHtml("# Heading\n\nBody.\n", "My Doc");
		expect(html).toContain("<title>My Doc</title>");
		expect(html).not.toContain('<header class="recto-doc-header">');
		expect(html).toContain('<h1 id="heading">Heading</h1>');
	});

	it("keeps a first passage between two rules in the page, the email and both previews", () => {
		const md = "---\n\nIntro the writer typed.\n\n---\n\nBody.\n";
		const email = emailInboxModel(md, "T");
		for (const text of [
			generateExportHtml(md, "T"),
			email.bodyHtml,
			email.preview,
			renderPreviewHtml(md),
		])
			expect(text).toMatch(/Intro the writer typed\.[\s\S]*Body\./);
	});

	it("keeps a line break the writer put in a table cell or on its own line", () => {
		const md =
			"one<BR>two\n\n<br />\n\n| a |\n| --- |\n| three<br>four |\n\n`<br>`\n";
		for (const html of [generateExportHtml(md, "T"), generateEmailHtml(md)]) {
			expect(html).toMatch(/one<br>\s*two/);
			expect(html).toMatch(/three<br>\s*four/);
			expect(html).toMatch(/<p[^>]*><br>\s*<\/p>/);
			expect(html).toMatch(/&#x3C;br><\/code>/);
		}
	});

	it("keeps footnote and heading links inside the page, each with a target", () => {
		const md =
			"One[^1], [first](#café-notes), [second](#café-notes-1), [top](/doc/abc).\n\n## Café *notes*\n\n## Café notes!\n\n[^1]: The note.\n";
		for (const html of [
			generateExportHtml(md, "T"),
			generateEmailHtml("One[^1].\n\n[^1]: The note.\n"),
			renderPreviewHtml("One[^1].\n\n[^1]: The note.\n"),
		]) {
			const page = new DOMParser().parseFromString(html, "text/html");
			const links = [...page.querySelectorAll("a[href^='#']")];
			expect(links.length).toBeGreaterThan(1);
			for (const link of links) {
				const id = decodeURIComponent(link.getAttribute("href") ?? "").slice(1);
				expect(page.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
			}
		}
		expect(generateExportHtml(md, "T")).toContain(
			`href="${window.location.origin}/doc/abc"`,
		);
	});

	it("gives headings no id in the email preview, which is part of Recto's own page", () => {
		const { bodyHtml } = emailInboxModel("# Share email\n", "T");
		expect(bodyHtml).toContain("Share email");
		expect(bodyHtml).not.toContain("id=");
	});

	it("renders GFM tables", () => {
		const md = "| a | b |\n| - | - |\n| 1 | 2 |\n";
		const html = generateExportHtml(md, "T");
		expect(html).toContain("<table>");
		expect(html).toContain("<td>1</td>");
	});

	it("drops script-scheme links from export and email HTML (another writer's text runs in our page)", () => {
		const md =
			"[a](javascript:alert(1)) [b](JAVASCRIPT:alert(2)) [c][r] <javascript:alert(3)> ![d](javascript:alert(4))\n\n[r]: vbscript:alert(5)\n";
		for (const html of [generateExportHtml(md, "T"), generateEmailHtml(md)]) {
			expect(html).toContain(">a</a>");
			expect(html).not.toMatch(/(href|src)="(javascript|vbscript):/i);
		}
	});
});

describe("diffLines", () => {
	it("marks added, removed, and unchanged lines", () => {
		const result = diffLines("a\nb\nc", "a\nx\nc");
		expect(result).toEqual([
			{ type: "same", text: "a" },
			{ type: "del", text: "b" },
			{ type: "add", text: "x" },
			{ type: "same", text: "c" },
		]);
	});
});
