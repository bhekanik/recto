import type { CheckSurface } from "@/lib/editor/checks";
import { dispatchFocusEditor } from "@/lib/keyboard/app-shortcuts";
import { toast } from "@/lib/ui/toast";
import { applyFixes, closeIssue } from "./active-check";
import { dismissIssues, undoDismiss } from "./dismissed";
import type { Issue, IssueFix } from "./types";

const UNDO_TAG = "writing-check-undo";

export function fixIssue(issue: Issue, fix: IssueFix): boolean {
	if (applyFixes([{ issue, fix }]) > 0) return true;
	toast("Nothing was replaced. Edit these words in the draft.", "info");
	return false;
}

export function fixAll(issues: readonly Issue[]): void {
	const changes = issues.flatMap((issue) =>
		issue.fixes[0] ? [{ issue, fix: issue.fixes[0] }] : [],
	);
	const fixed = applyFixes(changes);
	toast(
		fixed === changes.length
			? `${fixed} changed.`
			: `${fixed} of ${changes.length} changed. Edit the others in the draft.`,
		"info",
	);
}

export function editIssue(issue: Issue, surface: CheckSurface | null): void {
	if (!surface?.reveal(issue.id, true)) return;
	closeIssue();
	dispatchFocusEditor();
}

export function dictionaryWord(issue: Issue): string | null {
	return issue.rule === "SpellCheck" ? issue.text.replace(/['’]s?$/, "") : null;
}

export function dismissWithUndo(
	listKey: string | null,
	issues: readonly Issue[],
): void {
	if (!listKey) return;
	const keys = issues.map((issue) => issue.key);
	dismissIssues(listKey, keys);
	toast(
		issues.length === 1
			? "Suggestion dismissed."
			: `${issues.length} suggestions dismissed.`,
		"info",
		{
			tag: UNDO_TAG,
			action: { label: "Undo", run: () => undoDismiss(listKey, keys) },
		},
	);
}

export function turnOffWithUndo(
	rule: string,
	setCheckOff: (rule: string, off: boolean) => void,
): void {
	setCheckOff(rule, true);
	toast("That check is off in all your documents.", "info", {
		tag: UNDO_TAG,
		action: { label: "Undo", run: () => setCheckOff(rule, false) },
	});
}
