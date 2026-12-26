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
export type CheckPickDetail = { id: string; by: "click" | "hover" };

export function pickCheck(id: string, by: CheckPickDetail["by"]): void {
	window.dispatchEvent(
		new CustomEvent<CheckPickDetail>(CHECK_PICK_EVENT, { detail: { id, by } }),
	);
}

export function checkClass(issue: Issue): string {
	const base = `recto-check recto-check--${issue.category}`;
	return issue.severe ? `${base} recto-check--severe` : base;
}

type Box = { left: number; right: number; top: number; bottom: number };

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
): Issue | null {
	const hits = marks.filter((mark) => pos >= mark.from && pos <= mark.to);
	const words = hits.find((mark) => mark.issue.category !== "readability");
	return (words ?? hits[0])?.issue ?? null;
}

const HOVER_MS = 300;
const SENTENCE_HOVER_MS = 700;

export function checkPicker<View>(
	issueAt: (view: View, point: { x: number; y: number }) => Issue | null,
	hasSelection: (view: View) => boolean,
) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const cancel = () => clearTimeout(timer);
	return {
		cancel,
		click(view: View, event: MouseEvent) {
			if (event.button !== 0 || hasSelection(view)) return;
			const issue = issueAt(view, { x: event.clientX, y: event.clientY });
			if (issue && issue.category !== "readability")
				pickCheck(issue.id, "click");
		},
		mousemove(view: View, event: MouseEvent) {
			cancel();
			const { target, clientX: x, clientY: y } = event;
			if (event.buttons !== 0 || !(target instanceof Element)) return;
			if (!target.closest(".recto-check")) return;
			const pickAfter = (waited: number, delay: number) => {
				timer = setTimeout(() => {
					if (!target.isConnected || hasSelection(view)) return;
					const issue = issueAt(view, { x, y });
					if (!issue) return;
					if (
						issue.category === "readability" &&
						waited + delay < SENTENCE_HOVER_MS
					)
						pickAfter(waited + delay, SENTENCE_HOVER_MS - waited - delay);
					else pickCheck(issue.id, "hover");
				}, delay);
			};
			pickAfter(0, HOVER_MS);
		},
	};
}

export function cardAnchor(start: Box, end: Box): DOMRect {
	if (Math.abs(end.top - start.top) < 2)
		return new DOMRect(
			start.left,
			start.top,
			Math.max(1, end.right - start.left),
			start.bottom - start.top,
		);
	return new DOMRect(
		Math.min(start.left, end.left),
		start.top,
		1,
		end.bottom - start.top,
	);
}
