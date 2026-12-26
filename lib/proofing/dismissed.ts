"use client";

import { useSyncExternalStore } from "react";

const PREFIX = "recto:dismissed-checks:";
const MAX_PER_DOCUMENT = 500;
const NONE: readonly string[] = [];

const cache = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();

function load(documentId: string): readonly string[] {
	const cached = cache.get(documentId);
	if (cached) return cached;
	let keys = NONE;
	try {
		const stored: unknown = JSON.parse(
			window.localStorage.getItem(PREFIX + documentId) ?? "[]",
		);
		if (Array.isArray(stored))
			keys = stored.filter((key): key is string => typeof key === "string");
	} catch {
		keys = NONE;
	}
	cache.set(documentId, keys);
	return keys;
}

function save(documentId: string, keys: readonly string[]): void {
	cache.set(documentId, keys);
	try {
		if (keys.length)
			window.localStorage.setItem(PREFIX + documentId, JSON.stringify(keys));
		else window.localStorage.removeItem(PREFIX + documentId);
	} catch (error) {
		console.warn("Dismissed checks were not saved on this device", error);
	}
	for (const listener of listeners) listener();
}

export function dismissIssue(documentId: string, key: string): void {
	const keys = load(documentId);
	if (keys.includes(key)) return;
	save(documentId, [...keys, key].slice(-MAX_PER_DOCUMENT));
}

export function restoreDismissed(documentId: string): void {
	save(documentId, NONE);
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useDismissed(documentId: string | null): readonly string[] {
	return useSyncExternalStore(
		subscribe,
		() => (documentId ? load(documentId) : NONE),
		() => NONE,
	);
}
