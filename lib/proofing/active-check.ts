"use client";

import { useSyncExternalStore } from "react";

import type {
	CheckPickDetail,
	CheckSurface,
	Correction,
} from "@/lib/editor/checks";
import type { DraftStats, EngineState, Issue } from "./types";

export type ActiveCheck = {
	documentId: string;
	issues: readonly Issue[];
	dismissed: number;
	dismissalsKey: string | null;
	stats: DraftStats | null;
	engine: EngineState;
	surface: CheckSurface | null;
	beforeFix: () => void;
	retry?: () => void;
};

export type OpenIssue = {
	id: string;
	by: "click" | "hover" | "keyboard";
	wantsRewrite?: true;
	isStopped?: true;
};

export function hasFailed(check: ActiveCheck | null): boolean {
	return check !== null && check.stats === null && check.engine !== "loading";
}

export function suggestionCount(
	check: ActiveCheck,
): number | "checking" | "failed" {
	if (hasFailed(check)) return "failed";
	return check.stats ? check.issues.length : "checking";
}

type Snapshot = { check: ActiveCheck | null; open: OpenIssue | null };

const EMPTY: Snapshot = { check: null, open: null };
let snapshot = EMPTY;
const listeners = new Set<() => void>();

function update(next: Snapshot): void {
	snapshot = next;
	for (const listener of listeners) listener();
}

export function publishCheck(check: ActiveCheck | null): void {
	const { open } = snapshot;
	const stillThere =
		open && check?.issues.some((issue) => issue.id === open.id);
	update({ check, open: stillThere ? open : null });
}

export function openIssue(id: string, by: OpenIssue["by"]): void {
	if (by === "hover" && snapshot.open && snapshot.open.by !== "hover") return;
	update({ ...snapshot, open: { id, by } });
}

export function pickIssue({ id, by, editor }: CheckPickDetail): void {
	const active = snapshot.check?.surface?.element();
	if (active && active === editor) openIssue(id, by);
}

export function closeIssue(): void {
	if (snapshot.open) update({ ...snapshot, open: null });
}

function goTo(issue: Issue): boolean {
	if (!snapshot.check?.surface?.reveal(issue.id)) return false;
	openIssue(issue.id, "keyboard");
	return true;
}

export function openNextIssue(): boolean {
	const { check, open } = snapshot;
	if (open) {
		stepIssue(1);
		return true;
	}
	const issues = check?.issues ?? [];
	const id = check?.surface?.next(new Set(issues.map((issue) => issue.id)));
	const next = issues.find((issue) => issue.id === id);
	return next !== undefined && goTo(next);
}

export function openFirstIssue(): boolean {
	return snapshot.check?.issues.some(goTo) ?? false;
}

export function stepIssue(step: 1 | -1): boolean {
	const { check, open } = snapshot;
	const issues = check?.issues ?? [];
	const at = issues.findIndex((issue) => issue.id === open?.id);
	if (at === -1) return false;
	const ahead = [...issues.slice(at + 1), ...issues.slice(0, at)];
	return (step === 1 ? ahead : ahead.toReversed()).some(goTo);
}

export function askForRewrite(issue: Issue): void {
	const { open } = snapshot;
	const isHere = open?.id === issue.id;
	if (!isHere && !goTo(issue)) return;
	const by = isHere && open.by !== "keyboard" ? "click" : "keyboard";
	update({ ...snapshot, open: { id: issue.id, by, wantsRewrite: true } });
}

export function stopRewrite(id: string): void {
	const { open } = snapshot;
	if (open?.id === id)
		update({ ...snapshot, open: { id, by: open.by, isStopped: true } });
}

export function openOneOf(issues: readonly Issue[]): boolean {
	const at = issues.findIndex((issue) => issue.id === snapshot.open?.id);
	return [...issues.slice(at + 1), ...issues.slice(0, at + 1)].some(goTo);
}

export function setAside(isHandled: (issue: Issue) => boolean): void {
	const { check } = snapshot;
	if (!check) return;
	const issues = check.issues.filter((issue) => !isHandled(issue));
	update({ check: { ...check, issues }, open: null });
}

export function applyFixes(changes: readonly Correction[]): number {
	const { check } = snapshot;
	const { surface } = check ?? {};
	if (!check || !surface) return 0;
	check.beforeFix();
	const lastFirst = changes.toSorted((a, b) => b.issue.from - a.issue.from);
	const fixed =
		surface.replaceAll?.(lastFirst) ??
		lastFirst
			.filter(({ issue, fix }) => surface.replace(issue, fix))
			.map(({ issue }) => issue.id);
	if (fixed.length === 0) return 0;
	update({
		check: {
			...check,
			issues: check.issues.filter((issue) => !fixed.includes(issue.id)),
		},
		open: null,
	});
	return fixed.length;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useActiveCheck(): Snapshot {
	return useSyncExternalStore(
		subscribe,
		() => snapshot,
		() => EMPTY,
	);
}
