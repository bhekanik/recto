import {
	type DraftStats,
	type EnglishVariety,
	type Issue,
	type IssueCategory,
	type IssueFix,
	isCorrectness,
	type ReadingAudience,
} from "./types";

export const CATEGORY_LABELS: Record<IssueCategory, string> = {
	spelling: "Spelling",
	grammar: "Grammar",
	punctuation: "Punctuation",
	passive: "Passive voice",
	adverb: "Adverbs",
	weasel: "Wordy or vague",
	readability: "Hard sentences",
};

export const CATEGORY_HELP: Partial<Record<IssueCategory, string>> = {
	spelling: "These words are not in the dictionary.",
	passive: "Say who does it, if that matters.",
	adverb: "Cut it, or choose a stronger verb.",
	readability: "Split these, or cut what they can lose.",
};

export const VARIETY_LABELS: Record<EnglishVariety, string> = {
	american: "American",
	british: "British",
	australian: "Australian",
	canadian: "Canadian",
	indian: "Indian",
};

export const AUDIENCE_LABELS: Record<ReadingAudience, string> = {
	general: "Anyone",
	informed: "Readers who know the topic",
	expert: "Experts",
};

export function fixLabel(fix: IssueFix): string {
	if (fix.from === fix.to)
		return fix.text.trim() ? `Add “${fix.text.trim()}”` : "Add a space";
	if (fix.text === "") return "Remove";
	return fix.text.trim() ? fix.text : "Use one space";
}

export function ruleLabel(rule: string): string {
	const words = rule
		.replaceAll("-", " ")
		.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
		.toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

const counted = (count: number, one: string) =>
	`${count.toLocaleString()} ${count === 1 ? one : `${one}s`}`;

export function summaryOf(issues: readonly Issue[]): string {
	const mistakes = issues.filter((issue) =>
		isCorrectness(issue.category),
	).length;
	const notes = issues.length - mistakes;
	return [
		...(mistakes ? [counted(mistakes, "mistake")] : []),
		...(notes ? [counted(notes, "style note")] : []),
	].join(", ");
}

export function gradeSummary(stats: DraftStats): string {
	if (stats.grade === null) return "Nothing to measure yet";
	if (stats.grade <= 6) return "Easy for almost anyone to read";
	if (stats.grade <= 9) return "Clear for most readers";
	if (stats.grade <= 13) return "Takes some effort to read";
	return "Hard going for most readers";
}
