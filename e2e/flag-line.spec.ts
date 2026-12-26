import { expect, test } from "@playwright/test";
import {
	createDocument,
	deleteDocumentByTitle,
	E2E_PREFIX,
	focusRawEditorEnd,
	gotoStudio,
	switchMode,
} from "./support/helpers";

const TITLE = `${E2E_PREFIX}flag-line`;
const FLAG = "<!--flag: check this-->";
const LINES: [text: string, lines: number][] = [
	["A plain line.", 1],
	[`A flag ${FLAG} in the middle.`, 1],
	[`A flag at the end.${FLAG}`, 1],
	[`\u2060${FLAG}`, 1],
	[`A flag before a break.${FLAG}\\\nThe next line.`, 2],
];

test("a flag does not add an empty line in rich text", async ({ page }) => {
	await gotoStudio(page);
	await createDocument(page, TITLE);
	await switchMode(page, "raw");
	await focusRawEditorEnd(page);
	await page.keyboard.insertText(LINES.map(([text]) => text).join("\n\n"));
	await switchMode(page, "rich");

	const paragraphs = page.locator(".ProseMirror > p");
	await expect(paragraphs).toHaveCount(LINES.length);
	await expect(page.locator(".ProseMirror .recto-flag")).toHaveCount(4);
	const heights = await paragraphs.evaluateAll((all) =>
		all.map((paragraph) => paragraph.getBoundingClientRect().height),
	);
	const line = heights[0] ?? 0;
	expect(heights.map((height) => Math.round(height / line))).toEqual(
		LINES.map(([, lines]) => lines),
	);

	await deleteDocumentByTitle(page, TITLE);
});
