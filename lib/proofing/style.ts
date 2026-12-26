import { analyze, maskNonProse } from "@/lib/lint/analyze";
import { analyzeInParts } from "@/lib/lint/in-parts";
import type { LintIssue, LintOptions } from "@/lib/lint/types";
import {
	CLICHE,
	PASSIVE,
	vagueWordReason,
	WEAK_OPENING,
	WORDY,
} from "./reasons";
import { simplerWording } from "./simpler-wording";
import type { Example, FoundIssue, IssueFix } from "./types";

const EMPTY_WORDS = new Set(["quite", "rather", "somewhat", "various", "very"]);

const MEANING_BEARING_WORDS = new Set([
	"accidentally",
	"additionally",
	"allegedly",
	"alternatively",
	"approximately",
	"barely",
	"bristly",
	"bubbly",
	"consequently",
	"correctly",
	"crinkly",
	"crumbly",
	"cuddly",
	"currently",
	"daily",
	"deadly",
	"deliberately",
	"early",
	"equally",
	"eventually",
	"exactly",
	"exclusively",
	"few",
	"finally",
	"giggly",
	"hardly",
	"hourly",
	"immediately",
	"jiggly",
	"lately",
	"likely",
	"lonely",
	"many",
	"maybe",
	"mortally",
	"mostly",
	"nearly",
	"normally",
	"occasionally",
	"only",
	"partially",
	"partly",
	"possibly",
	"presumably",
	"previously",
	"probably",
	"quarterly",
	"rarely",
	"recently",
	"regularly",
	"repeatedly",
	"reportedly",
	"roughly",
	"scarcely",
	"seemingly",
	"seldom",
	"several",
	"shortly",
	"smelly",
	"sparkly",
	"timely",
	"usually",
	"weekly",
	"worldly",
	"wrinkly",
]);

function isRemovable(word: string): boolean {
	const lower = word.toLowerCase();
	if (EMPTY_WORDS.has(lower)) return true;
	return /^\p{L}+ly$/u.test(lower);
}

const NEGATION_BEFORE =
	/(?:\b(?:not|never|no|nor|without|cannot)|n['’]t)(?:\s+[\p{L}'’-]+){0,3}\s+$/iu;

function isNegated(source: string, issue: LintIssue): boolean {
	if (!isRemovable(issue.text) && !/^just$/i.test(issue.text)) return false;
	return NEGATION_BEFORE.test(
		source.slice(Math.max(0, issue.from - 60), issue.from),
	);
}

function removal(source: string, issue: LintIssue): IssueFix[] {
	if (!isRemovable(issue.text)) return [];
	const before = source.slice(Math.max(0, issue.from - 24), issue.from);
	const previous = /([\p{L}'’]+) $/u.exec(before)?.[1]?.toLowerCase();
	if (!previous || !/^[ .,;:!?)]/.test(source.slice(issue.to))) return [];
	if (["a", "an", "so", "as", "too", "how"].includes(previous)) return [];
	return [{ from: issue.from - 1, to: issue.to, text: "" }];
}

type Described = Pick<FoundIssue, "rule" | "message" | "example">;

function styleRule(issue: LintIssue): Described | null {
	const text = issue.text.replaceAll("\n", " ");
	const describe = (
		rule: string,
		{ because, example }: { because: string; example: Example },
	): Described => ({ rule, message: `“${text}” ${because}`, example });
	if (
		issue.category === "weasel" &&
		/^(?:(?:it|there)\s|(?:are|is) a number$)/i.test(text)
	)
		return null;
	if (issue.category === "passive") return describe("passive-voice", PASSIVE);
	if (issue.category === "adverb")
		return describe("adverb", vagueWordReason(text));
	if (/is repeated/i.test(issue.message)) return null;
	if (/clich/i.test(issue.message)) return describe("cliche", CLICHE);
	if (/wordy or unneeded/i.test(issue.message)) return describe("wordy", WORDY);
	if (/weasel word|can weaken meaning/i.test(issue.message))
		return describe("filler", vagueWordReason(text));
	return describe("weak-opening", WEAK_OPENING);
}

const AUXILIARY_BEFORE = /\b(?:am|are|be|been|being|is|was|were)\s+$/i;

function wholePassive(source: string, issue: LintIssue): LintIssue {
	const before = source.slice(Math.max(0, issue.from - 40), issue.from);
	const auxiliary = AUXILIARY_BEFORE.exec(before)?.[0];
	if (issue.category !== "passive" || !auxiliary || /\n\s*\n/.test(auxiliary))
		return issue;
	const from = issue.from - auxiliary.length;
	return { ...issue, from, text: source.slice(from, issue.to) };
}

export async function checkStyle(
	markdown: string,
	options: LintOptions,
	isWanted: () => Promise<boolean>,
): Promise<FoundIssue[]> {
	const lint =
		(await analyzeInParts(
			markdown,
			(part) => analyze(part, { ...options, readability: false }),
			isWanted,
		)) ?? [];
	const issues = lint.flatMap((found): FoundIssue[] => {
		const issue = wholePassive(markdown, found);
		const described = styleRule(issue);
		const isNeeded =
			MEANING_BEARING_WORDS.has(issue.text.toLowerCase()) ||
			isNegated(markdown, issue);
		if (!described || isNeeded) return [];
		return [
			{
				from: issue.from,
				to: issue.to,
				category: issue.category,
				...described,
				fixes: issue.category === "passive" ? [] : removal(markdown, issue),
			},
		];
	});
	return options.weasel
		? [...simplerWording(maskNonProse(markdown)), ...issues]
		: issues;
}
