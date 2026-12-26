import { expect, it } from "vitest";

import { analyze } from "./analyze";
import { analyzeInParts } from "./in-parts";

const ALL = { passive: true, readability: true, adverb: true, weasel: true };

it("finds the same issues in parts as in one go, fenced code left alone", async () => {
	const paragraph =
		"The report was written by Jane. She very quickly ran home.\n\n";
	const text = `${paragraph.repeat(60)}\`\`\`\nIt was very quickly done.\n\n${"It was very quickly done.\n\n".repeat(200)}\`\`\`\n\n${paragraph.repeat(60)}`;
	let parts = 0;
	const inParts = await analyzeInParts(
		text,
		(part) => {
			parts += 1;
			return analyze(part, ALL);
		},
		async () => true,
	);
	expect(parts).toBeGreaterThan(1);
	expect(inParts).toEqual(await analyze(text, ALL));
});
