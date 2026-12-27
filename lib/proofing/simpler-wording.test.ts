import { afterEach, describe, expect, it, vi } from "vitest";
import { simplerWording } from "./simpler-wording";

const offered = (prose: string) =>
	simplerWording(prose).map(({ fixes }) => fixes.map(({ text }) => text));

afterEach(() => vi.restoreAllMocks());

describe("simplerWording", () => {
	it.each([
		["a additional", ["more"]],
		["an additional", ["extra"]],
		["A\nadditional", ["more"]],
		["AN\u00a0additional", ["extra"]],
		["Keep an additional", ["extra"]],
		["😀an additional", ["extra"]],
		["𝐀 a additional", ["more"]],
		["additional", ["extra", "more"]],
		["𝐀a additional", ["extra", "more"]],
		["𝐀an additional", ["extra", "more"]],
		["éan additional", ["extra", "more"]],
		["a  additional", ["extra", "more"]],
	])("fits the wording to the article in %j", (prose, wordings) => {
		expect(offered(prose)).toEqual([wordings]);
	});

	it("does not copy the text before each match", () => {
		const prose = "We utilise an additional plan. ".repeat(100);
		const slice = vi.spyOn(String.prototype, "slice");
		const issues = simplerWording(prose);
		const copied = slice.mock.results.reduce(
			(total, { value }) => total + String(value).length,
			0,
		);
		slice.mockRestore();
		expect(issues).toHaveLength(200);
		expect(copied).toBeLessThan(prose.length);
	});
});
