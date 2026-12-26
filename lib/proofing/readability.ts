import retextEnglish from "retext-english";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";

import { maskNonProse } from "@/lib/lint/analyze";
import { parseMarkdown } from "@/lib/markdown/parse";
import type { DraftStats, FoundIssue, Range, ReadingAudience } from "./types";

export const HARD_SENTENCE_RULE = "hard-sentence";
const MIN_HARD_WORDS = 14;

const LIMITS: Record<ReadingAudience, { hard: number; veryHard: number }> = {
	general: { hard: 10, veryHard: 14 },
	informed: { hard: 13, veryHard: 17 },
	expert: { hard: 16, veryHard: 20 },
};

const english = unified().use(retextEnglish);

type Sentence = Range & { words: number; letters: number };

export function readingGrade(
	letters: number,
	words: number,
	sentences: number,
): number | null {
	if (words === 0 || sentences === 0) return null;
	const index = 4.71 * (letters / words) + 0.5 * (words / sentences) - 21.43;
	return Math.max(0, Math.round(index));
}

function sentencesIn(prose: string, block: Range): Sentence[] {
	const sentences: Sentence[] = [];
	const tree = english.parse(prose.slice(block.from, block.to));
	visit(tree, "SentenceNode", (node) => {
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		if (start === undefined || end === undefined) return SKIP;
		const text = prose.slice(block.from + start, block.from + end);
		const words = text.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu) ?? [];
		if (words.length === 0) return SKIP;
		sentences.push({
			from: block.from + start,
			to: block.from + end,
			words: words.length,
			letters: words.join("").replace(/[^\p{L}\p{N}]/gu, "").length,
		});
		return SKIP;
	});
	return sentences;
}

export function measureReadability(
	markdown: string,
	audience: ReadingAudience,
): { stats: DraftStats; issues: FoundIssue[] } {
	const prose = maskNonProse(markdown);
	const stats: DraftStats = {
		characters: 0,
		letters: 0,
		words: 0,
		sentences: 0,
		paragraphs: 0,
		hard: 0,
		veryHard: 0,
		grade: null,
	};
	const issues: FoundIssue[] = [];
	const limits = LIMITS[audience];

	visit(parseMarkdown(markdown), (node) => {
		if (node.type === "text" || node.type === "inlineCode")
			stats.characters += node.value.length;
		if (node.type !== "paragraph") return;
		const from = node.position?.start.offset;
		const to = node.position?.end.offset;
		if (from === undefined || to === undefined) return;
		const sentences = sentencesIn(prose, { from, to });
		if (sentences.length === 0) return;
		stats.paragraphs += 1;
		stats.sentences += sentences.length;
		for (const sentence of sentences) {
			stats.words += sentence.words;
			stats.letters += sentence.letters;
			const grade = readingGrade(sentence.letters, sentence.words, 1) ?? 0;
			if (sentence.words < MIN_HARD_WORDS || grade < limits.hard) continue;
			const severe = grade >= limits.veryHard;
			if (severe) stats.veryHard += 1;
			else stats.hard += 1;
			issues.push({
				from: sentence.from,
				to: sentence.to,
				rule: HARD_SENTENCE_RULE,
				category: "readability",
				message: severe
					? "This sentence is very hard to read. Split it, or cut what it can lose."
					: "This sentence is hard to read. A shorter one may land better.",
				fixes: [],
				severe,
			});
		}
	});

	stats.grade = readingGrade(stats.letters, stats.words, stats.sentences);
	return { stats, issues };
}
