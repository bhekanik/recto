import { safeReplacements } from "@/lib/markdown/safe-replacement";
import { measureReadability } from "./readability";
import { checkStyle } from "./style";
import {
	type CheckOptions,
	type CheckResult,
	type CorrectnessEngine,
	type DraftStats,
	type FoundIssue,
	type Issue,
	isCorrectness,
} from "./types";

export type StyleResult = { issues: FoundIssue[]; stats: DraftStats | null };

export async function runStyle(
	markdown: string,
	options: CheckOptions,
	isWanted: () => Promise<boolean> = async () => true,
): Promise<StyleResult> {
	const { stats, issues } = measureReadability(markdown, options.audience);
	if (!options.style || options.isOtherLanguage) return { stats, issues: [] };
	return {
		stats,
		issues: [
			...(options.style.readability ? issues : []),
			...(await checkStyle(markdown, options.style, isWanted)),
		],
	};
}

function hash(value: string): string {
	let result = 5381;
	for (let i = 0; i < value.length; i++)
		result = (Math.imul(result, 33) ^ value.charCodeAt(i)) >>> 0;
	return result.toString(36);
}

function neighbours(markdown: string, from: number, to: number): string {
	const before = markdown.slice(Math.max(0, from - 60), from);
	const after = markdown.slice(to, to + 60);
	const words = /[\p{L}\p{N}]+/gu;
	return [
		...(before.match(words) ?? []).slice(-2),
		"|",
		...(after.match(words) ?? []).slice(0, 2),
	].join(" ");
}

function identity(markdown: string, issue: FoundIssue): string {
	const text = markdown.slice(issue.from, issue.to);
	if (issue.category !== "readability")
		return `${text}\n${neighbours(markdown, issue.from, issue.to)}`;
	const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu));
	return [...words]
		.toSorted((a, b) => b.length - a.length || (a < b ? -1 : 1))
		.slice(0, 4)
		.toSorted()
		.join(" ");
}

function rank(issue: FoundIssue): number {
	if (isCorrectness(issue.category)) return issue.fixes.length ? 0 : 1;
	return issue.fixes.length ? 2 : 3;
}

function isWanted(issue: FoundIssue, options: CheckOptions): boolean {
	if (options.checksOff.includes(issue.rule)) return false;
	return isCorrectness(issue.category)
		? options.correctness
		: options.style?.[issue.category] === true;
}

export function combineIssues(
	markdown: string,
	found: readonly FoundIssue[],
	options: CheckOptions,
): Issue[] {
	const kept: FoundIssue[] = [];
	const taken: FoundIssue[] = [];
	const candidates = found
		.filter((issue) => isWanted(issue, options))
		.toSorted(
			(a, b) =>
				rank(a) - rank(b) || a.from - b.from || a.to - a.from - (b.to - b.from),
		);
	for (const issue of candidates) {
		if (issue.category === "readability") {
			kept.push(issue);
			continue;
		}
		if (taken.some((other) => issue.from < other.to && other.from < issue.to))
			continue;
		taken.push(issue);
		kept.push(issue);
	}
	const counts = new Map<string, number>();
	const makeSafe = safeReplacements(markdown);
	return kept
		.toSorted((a, b) => a.from - b.from || a.to - b.to)
		.map((issue) => {
			const text = markdown.slice(issue.from, issue.to);
			const key = hash(`${issue.rule}\n${identity(markdown, issue)}`);
			const nth = counts.get(key) ?? 0;
			counts.set(key, nth + 1);
			return {
				...issue,
				fixes: issue.fixes.flatMap((fix) => {
					if (markdown.slice(fix.from, fix.to).includes("<!--")) return [];
					const edit = makeSafe(fix);
					if (!edit) return [];
					return edit === fix ? fix : { ...fix, edit };
				}),
				text,
				key,
				id: nth ? `${key}-${nth}` : key,
			};
		});
}

export function toResult(
	markdown: string,
	options: CheckOptions,
	style: StyleResult,
	engine: CorrectnessEngine,
): CheckResult {
	if (options.isOtherLanguage || engine.state === "not-english")
		return { issues: [], stats: style.stats, engine: "not-english" };
	return {
		issues: combineIssues(
			markdown,
			[...engine.issues, ...style.issues],
			options,
		),
		stats: style.stats,
		engine: engine.state,
	};
}
