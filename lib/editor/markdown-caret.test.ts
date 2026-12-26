import { expect, it } from "vitest";

import { passageAtCaret } from "./markdown-caret";

it.each([
	["the copy that ends at the caret", "Same. Other. Same.", 18, 13],
	["the copy that starts at the caret", "Same. Other. Same.", 13, 13],
	["a copy the caret is a space away from", "Same. Other. ", 6, 0],
	["no copy when the caret is elsewhere", "Same. Other. Same.", 9, null],
	[
		"no copy when the caret is unknown and two exist",
		"Same. Same.",
		null,
		null,
	],
	["no copy when the caret touches two", "Same.Same.", 5, null],
])("finds %s", (_, markdown, caret, from) => {
	expect(passageAtCaret(markdown, "Same.", caret)?.from ?? null).toBe(from);
});
