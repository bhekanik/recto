import type { Issue, IssueFix } from "@/lib/proofing/types";

export type TextRange = { from: number; to: number };

export type CheckSource = {
	markdown: string;
	canApply?: (issue: Issue, fix: IssueFix) => boolean;
	show: (issues: readonly Issue[]) => boolean;
};

export type Correction = { issue: Issue; fix: IssueFix };

export type CheckSurface = {
	read: () => CheckSource | null;
	clear: () => void;
	replace: (issue: Issue, fix: IssueFix) => boolean;
	replaceAll?: (corrections: readonly Correction[]) => string[];
	reveal: (id: string, select?: boolean) => boolean;
	rangeIn: (id: string, markdown: string) => TextRange | null;
	rect: (id: string) => DOMRect | null;
	element: () => HTMLElement | null;
	next: (among: ReadonlySet<string>) => string | null;
};

export const CHECK_PICK_EVENT = "recto:check-pick";
export type CheckPickDetail = {
	id: string;
	by: "click" | "hover";
	editor: HTMLElement | null;
};

export function pickCheck(detail: CheckPickDetail): void {
	window.dispatchEvent(
		new CustomEvent<CheckPickDetail>(CHECK_PICK_EVENT, { detail }),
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
	among: ReadonlySet<string>,
): string | null {
	const wanted = marks.filter((mark) => among.has(mark.issue.id));
	const ahead = wanted.find((mark) => mark.from >= caret);
	return (ahead ?? wanted[0])?.issue.id ?? null;
}

export function pickableAt(
	marks: readonly CheckMark[],
	pos: number,
): Issue | null {
	const hits = marks.filter((mark) => pos >= mark.from && pos <= mark.to);
	const words = hits.find((mark) => mark.issue.category !== "readability");
	return (words ?? hits[0])?.issue ?? null;
}

const METAPHOR_MARKS =
	".recto-writing-lab-metaphor, .recto-writing-lab-metaphor-current, .recto-writing-lab-metaphor-quiet";

function hasMetaphorMarks(target: EventTarget | null): boolean {
	const editor =
		target instanceof Element
			? target.closest(".ProseMirror, .cm-content")
			: null;
	return editor?.querySelector(METAPHOR_MARKS) != null;
}

const HOVER_MS = 300;
const SENTENCE_HOVER_MS = 700;

export function checkPicker<View extends { dom: HTMLElement }>(
	issueAt: (view: View, point: { x: number; y: number }) => Issue | null,
	hasSelection: (view: View) => boolean,
) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const cancel = () => clearTimeout(timer);
	return {
		cancel,
		click(view: View, event: MouseEvent) {
			if (event.button !== 0 || hasSelection(view)) return;
			if (hasMetaphorMarks(event.target)) return;
			const issue = issueAt(view, { x: event.clientX, y: event.clientY });
			if (issue && issue.category !== "readability")
				pickCheck({ id: issue.id, by: "click", editor: view.dom });
		},
		mousemove(view: View, event: MouseEvent) {
			cancel();
			const { target, clientX: x, clientY: y } = event;
			if (event.buttons !== 0 || !(target instanceof Element)) return;
			if (!target.closest(".recto-check") || hasMetaphorMarks(target)) return;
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
					else pickCheck({ id: issue.id, by: "hover", editor: view.dom });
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
