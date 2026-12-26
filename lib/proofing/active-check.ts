"use client";

import { useSyncExternalStore } from "react";

import type { CheckSurface } from "@/lib/editor/checks";
import type { DraftStats, EngineState, Issue, IssueFix } from "./types";

export type ActiveCheck = {
	documentId: string;
	issues: readonly Issue[];
	stats: DraftStats | null;
	engine: EngineState;
	surface: CheckSurface | null;
	beforeFix: () => void;
};

export type OpenIssue = { id: string; by: "click" | "hover" | "keyboard" };

export function hasFailed(check: ActiveCheck | null): boolean {
	return check !== null && check.stats === null && check.engine !== "loading";
}

export function suggestionCount(
	check: ActiveCheck | null,
	isCounted: (issue: Issue) => boolean,
): number | null {
	return hasFailed(check)
		? null
		: (check?.issues.filter(isCounted).length ?? 0);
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

export function closeIssue(): void {
	if (snapshot.open) update({ ...snapshot, open: null });
}

export function openNextIssue(): boolean {
	const { check, open } = snapshot;
	const id = check?.surface?.next(open !== null);
	if (!id || !check?.surface?.reveal(id)) return false;
	openIssue(id, "keyboard");
	return true;
}

export function applyFix(issue: Issue, fix: IssueFix): boolean {
	const { check } = snapshot;
	if (!check?.surface) return false;
	check.beforeFix();
	if (!check.surface.replace(issue, fix)) return false;
	update({
		check: {
			...check,
			issues: check.issues.filter((other) => other.id !== issue.id),
		},
		open: null,
	});
	return true;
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
