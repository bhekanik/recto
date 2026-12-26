import type {
	DraftStats,
	EnglishVariety,
	IssueCategory,
	IssueFix,
	ReadingAudience,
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

export function gradeSummary(stats: DraftStats): string {
	if (stats.grade === null) return "Nothing to measure yet";
	if (stats.grade <= 6) return "Easy for almost anyone to read";
	if (stats.grade <= 9) return "Clear for most readers";
	if (stats.grade <= 13) return "Takes some effort to read";
	return "Hard going for most readers";
}
