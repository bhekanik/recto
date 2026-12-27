import { beforeEach, describe, expect, it, vi } from "vitest";

import { joinTyped } from "./join-typed";

const read = vi.hoisted(() => ({ characters: 0 }));

vi.mock("remark-parse", async (original) => {
	const { default: remarkParse } =
		await original<typeof import("remark-parse")>();
	return {
		default(this: ThisParameterType<typeof remarkParse>) {
			remarkParse.call(this);
			const { parser } = this;
			if (!parser) throw new Error("remark-parse set no parser");
			this.parser = (text, file) => {
				read.characters += text.length;
				return parser(text, file);
			};
		},
	};
});

const paragraphs = Array.from(
	{ length: 300 },
	(_, i) =>
		`Paragraph ${i} has **bold ${i}** words and a [link](https://a.com).`,
);
const page = `---\ntitle: Long\n---\n\n${paragraphs.join("\n\n- a\n- b\n\n")}\n`;

beforeEach(() => {
	read.characters = 0;
});

describe("a join of two long texts", () => {
	it.each([
		["at one place", "Paragraph 299 has", "Paragraph 299 now has"],
		["far apart", "Paragraph 9 has", "Paragraph 9 now has"],
	])("%s: reads each part of the text about once", (_name, from, to) => {
		const theirs = page.replace(from, to);
		const typed = page.replace("Paragraph 299 has", "Paragraph 299 still has");
		joinTyped(page, theirs, typed);
		expect(read.characters).toBeLessThan(page.length * 1.5);
	});
});
