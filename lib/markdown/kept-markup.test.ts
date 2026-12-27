import { describe, expect, it } from "vitest";

import { CORPUS_CASES } from "./corpus/cases";
import { targetKeeper } from "./kept-markup";
import { normalizeMarkdown } from "./normalize";

const DRAFT =
	"Pay [us](https://us.example) now ![logo](/logo.png).[^1]\n\nSee [it][bank] or https://bare.example.\n\n<br>\n\n[bank]: https://bank.example\n\n[^1]: A note.\n";

describe("targetKeeper", () => {
	const keeps = targetKeeper(DRAFT);

	it.each([
		["Pay [us]", "Pay ![](https://c.example) [us]"],
		["Pay [us]", "Pay ![logo](/logo.png) [us]"],
		["![logo](/logo.png)", "![logo](https://c.example)"],
		["[us](https://us.example)", "![us](https://us.example)"],
		["https://us.example", "https://evil.example"],
		["Pay [us]", "Pay ![it][bank] [us]"],
		["Pay [us]", "Pay https://evil.example [us]"],
		["Pay [us]", "Pay &#x77;ww.evil.example [us]"],
		["Pay [us]", "Pay <a href='https://evil.example'>x</a> [us]"],
		["Pay [us]", "[bank]: https://evil.example\n\nPay [us]"],
		["Pay [us]", "[new]: https://evil.example\n\nPay [us]"],
		["Pay [us]", "[^2]: Another note.\n\nPay [us]"],
		["Pay [us]", "<!-- hidden -->\n\nPay [us]"],
	])("refuses %j as %j", (from, to) => {
		expect(DRAFT).toContain(from);
		expect(keeps(DRAFT.replace(from, to))).toBe(false);
	});

	it.each([
		["Pay [us]", "**Settle** with [our team]"],
		["[us](https://us.example)", "us"],
		["[it][bank]", "[it](https://bank.example)"],
		["Pay [us]", "Pay [it][bank] [us]"],
		[
			"[us](https://us.example)",
			"[u](https://us.example) [s](https://us.example)",
		],
		["https://bare.example", "<https://bare.example>"],
		["Pay [us]", "Pay `![](x)` [us]"],
		["Pay [us]", "Pay \\!\\[](x) [us]"],
		["Pay [us]", "```\n![](https://c.example)\n```\n\nPay [us]"],
		["Pay [us]", "- Pay\n- [us]"],
		["A note.", "Another note."],
		["![logo](/logo.png)", ""],
	])("allows %j as %j", (from, to) => {
		expect(DRAFT).toContain(from);
		expect(keeps(DRAFT.replace(from, to))).toBe(true);
	});

	it("refuses a link to an address that the draft only defines", () => {
		const draft = "Pay us.\n\n[bank]: https://bank.example\n";
		const linked = draft.replace("us", "[us][bank]");
		expect(targetKeeper(draft)(linked)).toBe(false);
	});

	it("refuses a rewrite that uncovers a second address for a label", () => {
		const twice =
			"One.\n\n[a]: https://good.example\n\nSee [it][a].\n\n[a]: https://evil.example\n";
		const once = twice.replace("[a]: https://good.example\n\n", "");
		expect(targetKeeper(twice)(once)).toBe(false);
	});

	it("reads the same targets in the normal form of a draft", () => {
		for (const { input, name } of CORPUS_CASES) {
			const normal = normalizeMarkdown(input);
			expect([name, targetKeeper(input)(normal)]).toEqual([name, true]);
			expect([name, targetKeeper(normal)(input)]).toEqual([name, true]);
		}
	});
});
