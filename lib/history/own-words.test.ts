import { describe, expect, it } from "vitest";

import { replaceShown } from "./own-words";

function isGone(start: string, typed: string, next: string): boolean {
	return replaceShown({ text: start, own: [] }, typed, next).isOwnTextGone;
}

describe("replaceShown", () => {
	it.each([
		["a word that is a part of the new word", "Start art\n", "Start party\n"],
		["a word that starts the new word", "Start cat\n", "Start catalog\n"],
		["another skin tone", "Start 👍🏽\n", "Start 👍🏿\n"],
		["no skin tone", "Start 👍🏽\n", "Start 👍\n"],
		["another keycap", "Start *️⃣\n", "Start #️⃣\n"],
		["another flag", "Start 🇺🇸\n", "Start 🇫🇷\n"],
		["another currency", "Start €5\n", "Start $5\n"],
		["another Chinese word", "Start 我喜欢茶\n", "Start 我喜欢水\n"],
		["one of two equal words", "Start tea tea\n", "Start tea\n"],
		["a plus sign in a line", "Start 1 + 2\n", "Start 1 - 2\n"],
		["an equals sign in a line", "Start 1 = 2\n", "Start 1 - 2\n"],
	])("says that a word left: %s", (_name, typed, next) => {
		expect(isGone("Start\n", typed, next)).toBe(true);
	});

	const LONG = "A long line that nobody changes, to move words past it.\n";

	it.each([
		[
			"moved and wrapped again",
			`${LONG}\nAlpha beta.\n`,
			`Alpha\nbeta.\n\n${LONG}`,
		],
		[
			"in another emphasis",
			`${LONG}\n*Alpha* beta.\n`,
			`${LONG}\n_Alpha_ beta.\n`,
		],
		["quoted no more", `${LONG}\n> Alpha beta.\n`, `${LONG}\nAlpha beta.\n`],
		["code no more", `${LONG}\n\`Alpha\` beta.\n`, `${LONG}\nAlpha beta.\n`],
		[
			"before more words",
			`${LONG}\nAlpha beta&#x20;\n`,
			`${LONG}\nAlpha beta gamma.\n`,
		],
		[
			"a list with new numbers",
			`1. x\n2. Alpha\n3. beta\n`,
			`1. Alpha\n2. beta\n`,
		],
		["with another bullet", `${LONG}\n+ Alpha\n`, `${LONG}\n- Alpha\n`],
		["in a bullet without text", `${LONG}\n+`, `${LONG}\n-`],
		[
			"in a nested bullet",
			`${LONG}\n- Alpha\n  + beta\n`,
			`${LONG}\n- Alpha\n  - beta\n`,
		],
		["a list in a list", `${LONG}\n- 1. Alpha\n`, `${LONG}\n- 2. Alpha\n`],
		["a quoted list", `${LONG}\n> + 1) Alpha\n`, `${LONG}\n> - 2) Alpha\n`],
		["a heading", `Alpha\n===\n\n${LONG}`, `# Alpha\n\n${LONG}`],
		["a second heading", `Alpha\n---\n\n${LONG}`, `## Alpha\n\n${LONG}`],
	])("says nothing when every word stayed: %s", (_name, typed, next) => {
		const start = typed.startsWith("1. x") ? "1. x\n" : LONG;
		expect(isGone(start, typed, next)).toBe(false);
	});

	it("does not claim a word when this window only moved the breaks beside it", () => {
		const start = "One\n\ntwo three four\n";
		const typed = "One two\n\nthree four\n";
		expect(isGone(start, typed, "One\n\nthree four\n")).toBe(false);
	});

	it("says nothing when only punctuation left", () => {
		expect(isGone("Start\n", "Start, now!\n", "Start now\n")).toBe(false);
	});
});
