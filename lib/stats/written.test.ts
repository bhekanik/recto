import { describe, expect, it } from "vitest";

import { createWrittenWords } from "./written";

const MON = "2026-06-01";
const TUE = "2026-06-02";

describe("written words", () => {
	it("counts nothing for opening a document", () => {
		const words = createWrittenWords();
		words.observe("a", 2000, MON);
		expect(words.session("a")).toBe(0);
		expect(words.day(MON)).toBe(0);
		expect(words.days()).toEqual([]);
	});

	it("counts words added since opening, across documents", () => {
		const words = createWrittenWords();
		words.observe("a", 2000, MON);
		words.observe("a", 2050, MON);
		words.observe("b", 10, MON);
		words.observe("b", 25, MON);
		expect(words.session("a")).toBe(50);
		expect(words.session("b")).toBe(15);
		expect(words.day(MON)).toBe(65);
	});

	it("does not let cutting one document hide work in another", () => {
		const words = createWrittenWords();
		words.observe("a", 500, MON);
		words.observe("a", 100, MON);
		words.observe("b", 0, MON);
		words.observe("b", 30, MON);
		expect(words.session("a")).toBe(0);
		expect(words.day(MON)).toBe(30);
	});

	it("dates words when they are typed, not when they are saved", () => {
		const words = createWrittenWords();
		words.observe("a", 10, MON);
		words.observe("a", 110, MON);
		words.observe("a", 115, TUE);
		expect(words.day(MON)).toBe(100);
		expect(words.day(TUE)).toBe(5);
	});
});
