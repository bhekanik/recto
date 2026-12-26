import type { LintIssue } from "./types";

const PART_LENGTH = 4000;

export function proseParts(
	text: string,
	length = PART_LENGTH,
): { from: number; text: string }[] {
	const parts: { from: number; text: string }[] = [];
	let from = 0;
	let at = 0;
	let fence: string | null = null;
	let isAfterBlank = false;
	for (const line of text.split("\n")) {
		const isBlockStart = isAfterBlank && fence === null && /^\S/.test(line);
		if (isBlockStart && at - from >= length) {
			parts.push({ from, text: text.slice(from, at) });
			from = at;
		}
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (marker && fence === null) fence = marker;
		else if (marker && fence !== null && marker.startsWith(fence)) fence = null;
		isAfterBlank = line.trim() === "";
		at += line.length + 1;
	}
	parts.push({ from, text: text.slice(from) });
	return parts;
}

export async function analyzeInParts(
	text: string,
	analyze: (part: string) => Promise<LintIssue[]>,
	isWanted: () => Promise<boolean>,
): Promise<LintIssue[] | null> {
	const issues: LintIssue[] = [];
	for (const part of proseParts(text)) {
		if (!(await isWanted())) return null;
		for (const issue of await analyze(part.text)) {
			issues.push({
				...issue,
				from: issue.from + part.from,
				to: issue.to + part.from,
			});
		}
	}
	return issues;
}
