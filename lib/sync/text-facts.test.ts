import { describe, expect, it } from "vitest";

import { countWords, deriveTitleFromMarkdown } from "@/lib/markdown";
import header from "@/packages/editor-fixtures/header.json";
import { readTextFacts } from "./text-facts";

describe("readTextFacts", () => {
	it.each([
		...header.cases.map(({ markdown }) => markdown),
		"",
		"A plain paragraph with **bold** words.\n",
		"Intro first.\n\n## The <!--flag: name--> heading\n\n- one\n- two\n",
		"---\ntitle: From the header\nsubtitle: S\n---\n\n# Body heading\n",
		"---\nsubtitle: No title here\n---\n\n# Body heading\n\nText.\n",
		"---\ntitle: [broken\n---\n\nOnly a paragraph.\n",
	])("matches the separate word count and title for %j", (markdown) => {
		expect(readTextFacts(markdown)).toEqual({
			wordCount: countWords(markdown),
			title: deriveTitleFromMarkdown(markdown),
		});
	});
});
