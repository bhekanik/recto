"use client";

import { useSyncExternalStore } from "react";

import {
	onAccountDeleted,
	writeAccountItem,
} from "@/lib/studio/account-storage";

const PREFIX = "recto:dismissed-checks:";
const MAX_PER_DOCUMENT = 2_000;
const NONE: readonly string[] = [];

const cache = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();

function load(listKey: string): readonly string[] {
	const cached = cache.get(listKey);
	if (cached) return cached;
	let keys = NONE;
	try {
		const stored: unknown = JSON.parse(
			window.localStorage.getItem(PREFIX + listKey) ?? "[]",
		);
		if (Array.isArray(stored))
			keys = stored.filter((key): key is string => typeof key === "string");
	} catch {
		keys = NONE;
	}
	cache.set(listKey, keys);
	return keys;
}

function save(listKey: string, keys: readonly string[]): void {
	cache.set(listKey, keys);
	writeAccountItem(
		listKey.split(":")[0] ?? "",
		PREFIX + listKey,
		keys.length ? JSON.stringify(keys) : null,
	);
	for (const listener of listeners) listener();
}

export function dismissIssues(listKey: string, keys: readonly string[]): void {
	const before = load(listKey);
	const added = keys.filter((key) => !before.includes(key));
	if (added.length === 0) return;
	save(listKey, [...before, ...added].slice(-MAX_PER_DOCUMENT));
}

export function undoDismiss(listKey: string, keys: readonly string[]): void {
	save(
		listKey,
		load(listKey).filter((key) => !keys.includes(key)),
	);
}

export function restoreDismissed(listKey: string): void {
	save(listKey, NONE);
}

export function dismissalsKey(
	userId: string | null | undefined,
	documentId: string | null,
): string | null {
	return userId && documentId ? `${userId}:${documentId}` : null;
}

onAccountDeleted(() => {
	cache.clear();
	for (const listener of listeners) listener();
});

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useDismissed(listKey: string | null): readonly string[] {
	return useSyncExternalStore(
		subscribe,
		() => (listKey ? load(listKey) : NONE),
		() => NONE,
	);
}
