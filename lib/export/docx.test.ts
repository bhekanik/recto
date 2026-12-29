import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import { xml2js } from "xml-js";

import { DOCX_MIME_TYPE, generateDocxBlob } from "./docx";

// jszip and xml-js are guaranteed present as dependencies of docx (remark-docx's compiler);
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

const paragraphsOf = (xml: string) => xml.match(/<w:p>[\s\S]*?<\/w:p>/g) ?? [];
const textOf = (xml: string) =>
	[...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:(br|tab)\/>/g)]
		.map(([, text, element]) =>
			element === "br" ? "\n" : element === "tab" ? "\t" : text,
		)
		.join("");

describe("generateDocxBlob", () => {
	it("keeps a code block in a fixed-width font with its lines, spaces and tabs", async () => {
		const warn = vi.spyOn(console, "warn");
		const code = "def f():\n    return  1\n\n\tif x:\n\t\ty()  ";
		const blob = await generateDocxBlob(
			`Before.\n\n\`\`\`py\n${code}\n\`\`\`\n\nAfter.\n`,
			"T",
		);
		const xml = await unzipEntry(blob, "word/document.xml");
		const [before = "", block = "", after = ""] = paragraphsOf(xml);
		expect(textOf(block)).toBe(code);
		expect(block).toMatch(/<w:t xml:space="preserve"> {4}return {2}1<\/w:t>/);
		const runs = block.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? [];
		expect(runs).toHaveLength(5);
		for (const run of runs) expect(run).toContain('w:ascii="Courier New"');
		expect(block).toContain('<w:shd w:fill="F2F2F2"');
		expect(block).toContain('<w:ind w:left="400"/>');
		for (const prose of [before, after])
			expect(prose).not.toMatch(/Courier New|<w:shd|<w:ind/);
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it("indents code in a quote or a list, and keeps the marker of an item that starts with code", async () => {
		const blob = await generateDocxBlob(
			"> ```\n> quoted\n> ```\n\n1. one\n\n   ```\n   under one\n   ```\n\n2. ```\n   opens two\n   ```\n3. three\n\n- point\n- ```\n  dotted\n  ```\n",
			"T",
		);
		const xml = await unzipEntry(blob, "word/document.xml");
		const paragraph = (text: string) => {
			const found = paragraphsOf(xml).find((one) => textOf(one) === text);
			if (!found) throw new Error(`no paragraph ${text}`);
			return found;
		};
		const numberOf = (text: string) =>
			/<w:numId w:val="(\d+)"\/>/.exec(paragraph(text))?.[1];
		expect(paragraph("quoted")).toContain('<w:ind w:left="800"/>');
		expect(paragraph("under one")).toContain('<w:ind w:left="400"/>');
		expect(numberOf("under one")).toBeUndefined();
		expect(numberOf("one")).toBeDefined();
		expect(numberOf("opens two")).toBe(numberOf("one"));
		expect(numberOf("three")).toBe(numberOf("one"));
		expect(numberOf("dotted")).toBe(numberOf("point"));
		expect(numberOf("dotted")).not.toBe(numberOf("one"));
		for (const text of ["quoted", "under one", "opens two", "dotted"])
			expect(paragraph(text)).toContain('w:ascii="Courier New"');
	});

	it("keeps a code block that is in a footnote", async () => {
		const blob = await generateDocxBlob(
			"Text[^n].\n\n[^n]: Note.\n\n    ```\n    in a note\n    ```\n",
			"T",
		);
		const xml = await unzipEntry(blob, "word/footnotes.xml");
		expect(xml).toContain("in a note");
		expect(xml).toContain('w:ascii="Courier New"');
	});

	it.each([
		["bullet", "-", 2],
		["numbered", "1.", 3],
		["task", "- [ ]", 2],
	])("keeps every word of a %s list on the levels that the Word file defines", async (_, marker, indent) => {
		const words = Array.from({ length: 12 }, (_, at) => `level-${at + 1}`);
		const list = words
			.map((word, at) => `${" ".repeat(indent * at)}${marker} ${word}`)
			.join("\n");
		const blob = await generateDocxBlob(`${list}\n`, "Deep");
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const levels = [...documentXml.matchAll(/<w:ilvl w:val="(\d+)"\/>/g)];
		expect(levels.map(([, level]) => Number(level))).toEqual([
			0, 1, 2, 3, 4, 5, 5, 5, 5, 5, 5, 5,
		]);
		const numberingXml = await unzipEntry(blob, "word/numbering.xml");
		const lists = numberingXml.split("<w:abstractNum ").slice(1);
		expect(lists.length).toBeGreaterThan(0);
		for (const list of lists)
			for (const [, level] of levels)
				expect(list).toContain(`<w:lvl w:ilvl="${level}"`);
		for (const word of words) expect(documentXml).toContain(`>${word}<`);
	});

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

	it("turns a <br> into a Word line break, and leaves other text alone", async () => {
		const xml = await unzipEntry(
			await generateDocxBlob(
				"<br>\n\n| a |\n| --- |\n| three<br>four |\n\n> <br/>\n\n`<br>`\n",
				"T",
			),
			"word/document.xml",
		);
		expect(xml.match(/<w:br\/>/g)).toHaveLength(3);
		expect(xml.match(/&lt;br\/?&gt;/g)).toHaveLength(1);
		expect(xml).toMatch(/three[\s\S]*<w:br\/>[\s\S]*four/);
	});

	it("renders frontmatter title and subtitle at the top of the body and in Word properties", async () => {
		const blob = await generateDocxBlob(
			`---\ntitle: Secret Frontmatter Title\nsubtitle: Hidden subtitle\nsubject: Newsletter subject\npreview: Preheader text\ntags: [draft]\n---\n\n# Fixture Heading\n\nBody text.\n`,
			"Fallback",
		);
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const coreXml = await unzipEntry(blob, "docProps/core.xml");
		const stylesXml = await unzipEntry(blob, "word/styles.xml");

		const [title = "", subtitle = "", divider = "", heading = ""] =
			paragraphsOf(documentXml);
		expect(textOf(title)).toBe("Secret Frontmatter Title");
		expect(title).toContain('<w:pStyle w:val="Title"/>');
		expect(textOf(subtitle)).toBe("Hidden subtitle");
		expect(subtitle).toContain('<w:pStyle w:val="Subtitle"/>');
		expect(divider).toContain("<w:pBdr>");
		expect(textOf(heading)).toBe("Fixture Heading");

		expect(stylesXml).toContain('w:styleId="Subtitle"');
		expect(documentXml).not.toContain("title: Secret");
		expect(documentXml).not.toContain("Newsletter subject");
		expect(documentXml).not.toContain("Preheader text");
		expect(documentXml).not.toContain("tags:");

		expect(coreXml).toContain("<dc:title>Secret Frontmatter Title</dc:title>");
		expect(coreXml).toContain(
			"<dc:description>Hidden subtitle</dc:description>",
		);
	});

	it("renders title without subtitle and omits empty subtitle markup", async () => {
		const blob = await generateDocxBlob(
			`---\ntitle: Title Only\n---\n\nBody text.\n`,
			"Fallback",
		);
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const coreXml = await unzipEntry(blob, "docProps/core.xml");

		const [title = "", divider = "", body = ""] = paragraphsOf(documentXml);
		expect(textOf(title)).toBe("Title Only");
		expect(title).toContain('<w:pStyle w:val="Title"/>');
		expect(divider).toContain("<w:pBdr>");
		expect(textOf(body)).toBe("Body text.");
		expect(documentXml).not.toContain('w:val="Subtitle"');
		expect(coreXml).toContain("<dc:title>Title Only</dc:title>");
		expect(coreXml).not.toContain("<dc:description>");
	});

	it("renders subtitle without title and falls back to the passed title in Word properties", async () => {
		const blob = await generateDocxBlob(
			`---\ntitle: "   "\nsubtitle: Subtitle Only\n---\n\nBody text.\n`,
			"Fallback Title",
		);
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const coreXml = await unzipEntry(blob, "docProps/core.xml");

		const [subtitle = "", divider = "", body = ""] = paragraphsOf(documentXml);
		expect(textOf(subtitle)).toBe("Subtitle Only");
		expect(subtitle).toContain('<w:pStyle w:val="Subtitle"/>');
		expect(divider).toContain("<w:pBdr>");
		expect(textOf(body)).toBe("Body text.");
		expect(documentXml).not.toContain('w:val="Title"');
		expect(coreXml).toContain("<dc:title>Fallback Title</dc:title>");
		expect(coreXml).toContain("<dc:description>Subtitle Only</dc:description>");
	});

	it("emits no header when frontmatter has no title or subtitle and never duplicates a leading H1", async () => {
		const blob = await generateDocxBlob(
			"# My Heading\n\nBody.\n",
			"My Heading",
		);
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const coreXml = await unzipEntry(blob, "docProps/core.xml");

		const paragraphs = paragraphsOf(documentXml);
		expect(paragraphs).toHaveLength(2);
		expect(textOf(paragraphs[0] ?? "")).toBe("My Heading");
		expect(textOf(paragraphs[1] ?? "")).toBe("Body.");
		expect(documentXml).not.toContain("<w:pBdr>");
		expect(coreXml).toContain("<dc:title>My Heading</dc:title>");
	});

	it("emits no empty heading or title property when all titles and subtitles are blank", async () => {
		const blob = await generateDocxBlob(
			`---\ntitle: "  "\nsubtitle: "\\t "\n---\n\nBody.\n`,
			"   ",
		);
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const coreXml = await unzipEntry(blob, "docProps/core.xml");

		const paragraphs = paragraphsOf(documentXml);
		expect(paragraphs).toHaveLength(1);
		expect(textOf(paragraphs[0] ?? "")).toBe("Body.");
		expect(documentXml).not.toContain('w:val="Title"');
		expect(documentXml).not.toContain('w:val="Subtitle"');
		expect(coreXml).not.toContain("<dc:title>");
		expect(coreXml).not.toContain("<dc:description>");
	});

	it("renders a frontmatter-only document with no body paragraphs", async () => {
		const blob = await generateDocxBlob(
			`---\ntitle: Standalone Title\nsubtitle: Standalone Subtitle\n---\n`,
			"Fallback",
		);
		const documentXml = await unzipEntry(blob, "word/document.xml");
		const [title = "", subtitle = "", divider = ""] = paragraphsOf(documentXml);
		expect(textOf(title)).toBe("Standalone Title");
		expect(textOf(subtitle)).toBe("Standalone Subtitle");
		expect(divider).toContain("<w:pBdr>");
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

	it("keeps a first passage between two rules", async () => {
		const blob = await generateDocxBlob(
			"---\n\nIntro the writer typed.\n\n---\n\nBody.\n",
			"T",
		);
		expect(await unzipEntry(blob, "word/document.xml")).toContain(
			"Intro the writer typed.",
		);
	});

	it("keeps the text of an image that is itself a link", async () => {
		const blob = await generateDocxBlob(
			"[![a harbour](/i.png)](https://safe.example)\n\n[![a boat][r]](https://safe.example)\n\n[r]: /i.png\n",
			"T",
		);
		const xml = await unzipEntry(blob, "word/document.xml");
		expect(xml).toContain("a harbour");
		expect(xml).toContain("a boat");
		expect(xml).not.toContain("externalHyperlink");
	});

	it("writes a reference image as the same link as a normal image", async () => {
		const xmlOf = async (image: string) => {
			const blob = await generateDocxBlob(
				`See ${image} and [text][r].\n\n[r]: /i.png\n`,
				"T",
			);
			const [body, rels] = await Promise.all([
				unzipEntry(blob, "word/document.xml"),
				unzipEntry(blob, "word/_rels/document.xml.rels"),
			]);
			const targets = [
				...body.matchAll(/<w:hyperlink [^>]*r:id="([^"]+)"/g),
			].map(
				([, id]) =>
					new RegExp(`Id="${id}"[^>]*Target="([^"]*)"`).exec(rels)?.[1] ??
					new RegExp(`Target="([^"]*)"[^>]*Id="${id}"`).exec(rels)?.[1],
			);
			return { targets, text: body.replace(/<[^>]+>/g, "") };
		};
		const url = `${window.location.origin}/i.png`;
		const reference = await xmlOf("![pic][r]");
		expect(reference).toEqual({
			targets: [url, url],
			text: "See pic and text.",
		});
		expect(reference).toEqual(await xmlOf("![pic](/i.png)"));
	});

	it("writes valid XML in every part whatever characters the text holds", async () => {
		const bad = "a\u000bb\u0001c\ud83dd\uffffe\ufffef";
		const blob = await generateDocxBlob(
			`---\ntitle: "T\\x01\\v\\uFFFE"\nsubtitle: "S\\x01\\vX\\uFFFE"\n---\n\n# ${bad}\n\n${bad} \`${bad}\` <b title="${bad}"> [${bad}](https://a.example/${bad}) ![${bad}](/i.png) [r][r] n[^n]\n\n\`\`\`\n${bad}\n\`\`\`\n\n| ${bad} |\n| - |\n| 🎉 |\n\n[r]: https://b.example/${bad}\n[^n]: ${bad}\n`,
			`Fallback ${bad}`,
		);
		const zip = await JSZip.loadAsync(await blob.arrayBuffer());
		const parts = Object.values(zip.files).filter(({ name }) =>
			/\.(xml|rels)$/.test(name),
		);
		expect(parts.length).toBeGreaterThan(5);
		for (const part of parts) {
			const xml = await part.async("string");
			expect(() => xml2js(xml), part.name).not.toThrow();
			expect(xml, part.name).not.toMatch(
				/[^\t\n\r\u{20}-\u{d7ff}\u{e000}-\u{fffd}\u{10000}-\u{10ffff}]/u,
			);
		}
		const body = await unzipEntry(blob, "word/document.xml");
		expect(body).toContain("🎉");
		expect(body).toMatch(/>a<\/w:t><\/w:r><w:r>.*?<w:br\/>.*?>bcdef</);
	});
});
