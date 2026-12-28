import { describe, expect, it } from "vitest";

import { textEdits } from "@/lib/review/merge";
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

	it("reports lost own words when a line prefix is inserted or a newline splits a word", () => {
		expect(
			replaceShown(
				{ text: "abc\ndef", own: [{ from: 4, to: 7 }] },
				"abc\ndef",
				"abc\nXdef",
			).isOwnTextGone,
		).toBe(true);
		expect(
			replaceShown(
				{ text: "alpha\nbeta\ngamma\n", own: [] },
				"alpha\nbeta\ngamm\na\n",
				"alpha\nbeta\nganew mm\na\n",
			).isOwnTextGone,
		).toBe(true);
	});

	it("matches full-text word counting across 500 random 3-step edits", () => {
		const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
		const layout =
			/&#x20;|^(?:[ \t>]*(?:[-+*]|\d+[.)])(?=\s|$))+|^[ \t>]*=+[ \t]*$/gm;
		const noWord = /^[\s\p{P}`|~<>]*$/u;
		const fullWords = (
			text: string,
			parts?: { from: number; to: number }[],
		) => {
			const plain = text.replace(layout, (m) => " ".repeat(m.length));
			const out: { from: number; to: number; word: string }[] = [];
			let next = 0;
			for (const { segment, index: from } of segmenter.segment(plain)) {
				const to = from + segment.length;
				if (parts) {
					while ((parts[next]?.to ?? Infinity) <= from) next++;
					const part = parts[next];
					if (!part) break;
					if (part.from >= to) continue;
				}
				if (noWord.test(segment)) continue;
				out.push({ from, to, word: segment.replace(/^_+|_+$/g, "") });
			}
			return out;
		};
		const missingFull = (
			text: string,
			parts: { from: number; to: number }[],
			other: string,
		) => {
			if (parts.length === 0) return [];
			const counts = new Map<string, number>();
			for (const { word } of fullWords(text)) {
				counts.set(word, (counts.get(word) ?? 0) + 1);
			}
			for (const { word } of fullWords(other)) {
				counts.set(word, (counts.get(word) ?? 0) - 1);
			}
			return fullWords(text, parts).filter(
				({ word }) => (counts.get(word) ?? 0) > 0,
			);
		};
		const pieces = [
			"alpha",
			"beta",
			"gamma",
			"delta",
			"\n",
			" ",
			"X",
			"new",
			"- ",
		];
		let state = 1337;
		const rand = () => {
			state = (state * 48271) % 2147483647;
			return state / 2147483647;
		};
		const mutate = (text: string) => {
			let out = text;
			const steps = 1 + Math.floor(rand() * 3);
			for (let s = 0; s < steps; s++) {
				const at = Math.floor(rand() * (out.length + 1));
				const del = Math.min(out.length - at, Math.floor(rand() * 5));
				const ins = pieces[Math.floor(rand() * pieces.length)] ?? "";
				out = out.slice(0, at) + ins + out.slice(at + del);
			}
			return out;
		};
		const overlapRange = (
			a: { from: number; to: number },
			b: { from: number; to: number },
		) => {
			const from = Math.max(a.from, b.from);
			const to = Math.min(a.to, b.to);
			return from < to ? [{ from, to }] : [];
		};
		const followFull = (
			before: { text: string; own: { from: number; to: number }[] },
			after: string,
		) => {
			const own: { from: number; to: number }[] = [];
			const removed: { from: number; to: number }[] = [];
			const added: { from: number; to: number }[] = [];
			let at = 0;
			let shift = 0;
			const keep = (part: { from: number; to: number }) => {
				for (const range of before.own) {
					for (const { from, to } of overlapRange(range, part)) {
						own.push({ from: from + shift, to: to + shift });
					}
				}
			};
			for (const { from, to, insert } of textEdits(before.text, after)) {
				keep({ from: at, to: from });
				for (const range of before.own) {
					removed.push(...overlapRange(range, { from, to }));
				}
				if (insert !== "") {
					added.push({ from: from + shift, to: from + shift + insert.length });
				}
				at = to;
				shift += insert.length - (to - from);
			}
			keep({ from: at, to: before.text.length });
			return { own, removed, added };
		};
		for (let i = 0; i < 500; i++) {
			const base = Array.from(
				{ length: 4 + Math.floor(rand() * 6) },
				() => pieces[Math.floor(rand() * pieces.length)] ?? "",
			).join("");
			const shown = mutate(base);
			const next = mutate(shown);
			const actual = replaceShown({ text: base, own: [] }, shown, next);
			const typed = followFull({ text: base, own: [] }, shown);
			const own = [
				...typed.own,
				...missingFull(shown, typed.added, base).map(({ from, to }) => ({
					from,
					to,
				})),
			].sort((a, b) => a.from - b.from);
			const { own: left, removed } = followFull({ text: shown, own }, next);
			const expectedGone = missingFull(shown, removed, next).length > 0;
			expect(actual.isOwnTextGone, `seed ${i}`).toBe(expectedGone);
			expect(actual.words.own, `seed ${i}`).toEqual(left);
		}
	});
});
