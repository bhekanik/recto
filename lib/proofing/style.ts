import { analyze, maskNonProse } from "@/lib/lint/analyze";
import { analyzeInParts } from "@/lib/lint/in-parts";
import type { LintIssue, LintOptions } from "@/lib/lint/types";
import { simplerWording } from "./simpler-wording";
import type { FoundIssue, IssueFix } from "./types";

const EMPTY_WORDS = new Set(["quite", "rather", "somewhat", "various", "very"]);

const MEANING_BEARING_WORDS = new Set([
	"allegedly",
	"barely",
	"daily",
	"early",
	"few",
	"hardly",
	"likely",
	"many",
	"mostly",
	"nearly",
	"only",
	"partially",
	"partly",
	"possibly",
	"presumably",
	"probably",
	"rarely",
	"recently",
	"reportedly",
	"roughly",
	"scarcely",
	"seldom",
	"seemingly",
	"several",
	"usually",
	"weekly",
]);

function isRemovable(word: string): boolean {
	const lower = word.toLowerCase();
	if (EMPTY_WORDS.has(lower)) return true;
	return /^\p{L}+ly$/u.test(lower);
}

function removal(source: string, issue: LintIssue): IssueFix[] {
	if (!isRemovable(issue.text)) return [];
	const before = source.slice(Math.max(0, issue.from - 24), issue.from);
	const previous = /([\p{L}'’]+) $/u.exec(before)?.[1]?.toLowerCase();
	if (!previous || !/^[ .,;:!?)]/.test(source.slice(issue.to))) return [];
	if (["a", "an", "not", "never", "so", "as", "too", "how"].includes(previous))
		return [];
	if (/n['’]t$/.test(previous)) return [];
	return [{ from: issue.from - 1, to: issue.to, text: "" }];
}

function styleRule(issue: LintIssue): { rule: string; message: string } | null {
	const text = issue.text.replaceAll("\n", " ");
	if (issue.category === "weasel" && /^(?:it|there)\s/i.test(text)) return null;
	if (issue.category === "passive")
		return {
			rule: "passive-voice",
			message: `“${text}” is in the passive voice. Say who does it, if that matters.`,
		};
	if (issue.category === "adverb")
		return {
			rule: "adverb",
			message: `“${text}” is an adverb. Cut it, or choose a stronger verb.`,
		};
	if (/is repeated/i.test(issue.message)) return null;
	if (/clich/i.test(issue.message))
		return {
			rule: "cliche",
			message: `“${text}” is a cliché. Say it your own way.`,
		};
	if (/wordy or unneeded/i.test(issue.message))
		return {
			rule: "wordy",
			message: `“${text}” is wordy. Cut it, or use fewer words.`,
		};
	if (/weasel word|can weaken meaning/i.test(issue.message))
		return {
			rule: "filler",
			message: `“${text}” is vague. Cut it, or say exactly what you mean.`,
		};
	return {
		rule: "weak-opening",
		message: `“${text}” delays the point. Start with the subject.`,
	};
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
		const isNeeded = MEANING_BEARING_WORDS.has(issue.text.toLowerCase());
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
