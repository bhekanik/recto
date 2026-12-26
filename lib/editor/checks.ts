import type { Issue, IssueFix } from "@/lib/proofing/types";

export type CheckSource = {
	markdown: string;
	show: (issues: readonly Issue[]) => boolean;
};

export type CheckSurface = {
	read: () => CheckSource | null;
	clear: () => void;
	replace: (issue: Issue, fix: IssueFix) => boolean;
	reveal: (id: string, select?: boolean) => boolean;
	rect: (id: string) => DOMRect | null;
	element: () => HTMLElement | null;
	next: (after: boolean) => string | null;
};

export const CHECK_PICK_EVENT = "recto:check-pick";
export type CheckPickDetail = { id: string };

export function pickCheck(id: string): void {
	window.dispatchEvent(
		new CustomEvent<CheckPickDetail>(CHECK_PICK_EVENT, { detail: { id } }),
	);
}

export function checkClass(issue: Issue): string {
	const base = `recto-check recto-check--${issue.category}`;
	return issue.severe ? `${base} recto-check--severe` : base;
}

export type CheckMark = { issue: Issue; from: number; to: number };

export function nextMark(
	marks: readonly CheckMark[],
	caret: number,
	after: boolean,
): string | null {
	const ahead = marks.find((mark) =>
		after ? mark.from > caret : mark.from >= caret,
	);
	return (ahead ?? marks[0])?.issue.id ?? null;
}

export function pickableAt(
	marks: readonly CheckMark[],
	pos: number,
): string | null {
	const hit = marks.find(
		(mark) =>
			mark.issue.category !== "readability" &&
			pos >= mark.from &&
			pos <= mark.to,
	);
	return hit?.issue.id ?? null;
}
