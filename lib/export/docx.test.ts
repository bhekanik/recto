import JSZip from "jszip";
import { describe, expect, it } from "vitest";

import { DOCX_MIME_TYPE, generateDocxBlob } from "./docx";

// jszip is guaranteed present as a dependency of docx (remark-docx's compiler);
// no zip dependency is added for these tests (plan 020 step 3).

const FIXTURE = `---
title: Secret Frontmatter Title
subtitle: Hidden subtitle
---

# Fixture Heading

Some **bold** and *italic* text with a [relative link](/doc/abc) and a footnote[^n].

| Left | Center | Right |
| :--- | :----: | ----: |
| l1   | c1     | r1    |

- [ ] open task
- [x] done task

![diagram alt text](/storage/diagram.png)

[^n]: The footnote body text lives here.
`;

async function unzipEntry(blob: Blob, path: string): Promise<string> {
	const zip = await JSZip.loadAsync(await blob.arrayBuffer());
	const entry = zip.file(path);
	expect(entry, `${path} missing from archive`).not.toBeNull();
	if (!entry) throw new Error(`${path} missing from archive`);
	return entry.async("string");
}

describe("generateDocxBlob", () => {
	it("produces a non-empty blob with the Word MIME type", async () => {
		const blob = await generateDocxBlob(FIXTURE, "Fallback");
		expect(blob.type).toBe(DOCX_MIME_TYPE);
		expect(blob.size).toBeGreaterThan(0);
	});

	it("emits real OOXML: heading in document.xml, footnote in footnotes.xml", async () => {
		const blob = await generateDocxBlob(FIXTURE, "Fallback");
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const footnotesXml = await unzipEntry(blob, "word/footnotes.xml");

		expect(documentXml).toContain("Fixture Heading");
		// Real Word footnotes — not inline superscript-link degradation.
		expect(footnotesXml).toContain("The footnote body text lives here.");
		// GFM table alignment survives into OOXML justification values.
		for (const align of ["left", "center", "right"]) {
			expect(documentXml).toContain(`<w:jc w:val="${align}"/>`);
		}
		// Task list items render (checkbox glyphs live in word/numbering.xml).
		expect(documentXml).toContain("open task");
		expect(documentXml).toContain("done task");
	});

	it("never renders frontmatter into the document body", async () => {
		const blob = await generateDocxBlob(FIXTURE, "Fallback");
		const documentXml = await unzipEntry(blob, "word/document.xml");
		expect(documentXml).not.toContain("Secret Frontmatter Title");
		expect(documentXml).not.toContain("Hidden subtitle");
	});

	it("rewrites images to hyperlinks and absolutizes relative link urls", async () => {
		const blob = await generateDocxBlob(FIXTURE, "Fallback");
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const relsXml = await unzipEntry(blob, "word/_rels/document.xml.rels");

		const origin = window.location.origin;
		// v1 image posture: alt text as hyperlink to the absolute URL.
		expect(documentXml).toContain("diagram alt text");
		expect(relsXml).toContain(
			`Target="${new URL("/storage/diagram.png", origin).href}"`,
		);
		// Root-relative links resolve against the app origin (pitfall 2.1.4).
		expect(relsXml).toContain(`Target="${new URL("/doc/abc", origin).href}"`);
	});

	it("keeps the text of a script or file link but not its target (the file is opened elsewhere)", async () => {
		const blob = await generateDocxBlob(
			"[inline](javascript:alert(1)) [by reference][r] [local](file:///etc/passwd)\n\n[r]: vbscript:x\n",
			"T",
		);
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const relsXml = await unzipEntry(blob, "word/_rels/document.xml.rels");
		for (const text of ["inline", "by reference", "local"])
			expect(documentXml).toContain(text);
		expect(relsXml).not.toMatch(/Target="(javascript|vbscript|file):/);
	});

	it("writes reference links as web addresses and uses the first definition of a label", async () => {
		const blob = await generateDocxBlob(
			"[share][a] [relative][b] [control][c] [twice][d]\n\n[a]: \\\\\\\\evil.com\\\\share\\\\x.docm\n[b]: /doc/abc\n[c]: <java\u0001script:alert(1)>\n[d]: https://safe.example/\n[d]: javascript:alert(1)\n",
			"T",
		);
		const relsXml = await unzipEntry(blob, "word/_rels/document.xml.rels");
		const targets = [
			...relsXml.matchAll(/Target="([^"]*)" TargetMode="External"/g),
		].map(([, target]) => target);
		const origin = window.location.origin;
		expect(targets).toHaveLength(4);
		expect(targets).toContain(`${origin}/doc/abc`);
		expect(targets).toContain("https://safe.example/");
		for (const target of targets) expect(target).toMatch(/^https?:\/\//);
	});
});
