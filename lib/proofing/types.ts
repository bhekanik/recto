import type { LintCategory, LintOptions } from "../lint/types";

export type Range = { from: number; to: number };

export const CORRECTNESS_CATEGORIES = [
	"spelling",
	"grammar",
	"punctuation",
] as const;
export type CorrectnessCategory = (typeof CORRECTNESS_CATEGORIES)[number];
export type IssueCategory = CorrectnessCategory | LintCategory;

export const ENGLISH_VARIETIES = [
	"american",
	"british",
	"australian",
	"canadian",
	"indian",
] as const;
export type EnglishVariety = (typeof ENGLISH_VARIETIES)[number];
export type EnglishVarietySetting = "auto" | EnglishVariety;

export const READING_AUDIENCES = ["general", "informed", "expert"] as const;
export type ReadingAudience = (typeof READING_AUDIENCES)[number];

export type IssueFix = Range & {
	text: string;
	edit?: Range & { text: string };
};

export type Example = { before: string; after: string };

export type FoundIssue = Range & {
	rule: string;
	category: IssueCategory;
	message: string;
	fixes: IssueFix[];
	severe?: boolean;
	example?: Example;
};

export type Issue = FoundIssue & {
	id: string;
	key: string;
	text: string;
};

export type CheckOptions = {
	correctness: boolean;
	style: LintOptions | null;
	variety: EnglishVariety;
	isOtherLanguage?: boolean;
	audience: ReadingAudience;
	dictionary: readonly string[];
	checksOff: readonly string[];
};

export type DraftStats = {
	characters: number;
	letters: number;
	words: number;
	sentences: number;
	paragraphs: number;
	hard: number;
	veryHard: number;
	grade: number | null;
};

export type EngineState = "loading" | "ready" | "unavailable" | "not-english";

export type CorrectnessEngine = {
	state: EngineState;
	issues: FoundIssue[];
};

export type CheckResult = {
	issues: Issue[];
	stats: DraftStats | null;
	engine: EngineState;
};

export function isCorrectness(
	category: IssueCategory,
): category is CorrectnessCategory {
	return (CORRECTNESS_CATEGORIES as readonly string[]).includes(category);
}
