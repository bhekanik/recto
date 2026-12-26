"use client";

import { useSyncExternalStore } from "react";

import { readDeviceOwner } from "@/lib/studio/device-owner";

const PREFIX = "recto:dismissed-checks:";
const MAX_PER_DOCUMENT = 2_000;
const NONE: readonly string[] = [];

const cache = new Map<string, readonly string[]>();
let loadedFor: string | null = null;
const listeners = new Set<() => void>();

function load(documentId: string): readonly string[] {
	const cached = cache.get(documentId);
	if (cached) return cached;
	loadedFor ??= readDeviceOwner();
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
		if (loadedFor !== null && loadedFor !== readDeviceOwner())
			console.warn("Another account uses this device now");
		else if (keys.length)
			window.localStorage.setItem(PREFIX + documentId, JSON.stringify(keys));
		else window.localStorage.removeItem(PREFIX + documentId);
	} catch (error) {
		console.warn("Dismissed checks were not saved on this device", error);
	}
	for (const listener of listeners) listener();
}

export function dismissIssues(
	documentId: string,
	keys: readonly string[],
): void {
	const before = load(documentId);
	const added = keys.filter((key) => !before.includes(key));
	if (added.length === 0) return;
	save(documentId, [...before, ...added].slice(-MAX_PER_DOCUMENT));
}

export function undoDismiss(documentId: string, keys: readonly string[]): void {
	save(
		documentId,
		load(documentId).filter((key) => !keys.includes(key)),
	);
}

export function restoreDismissed(documentId: string): void {
	save(documentId, NONE);
}

export function forgetDismissed(): void {
	cache.clear();
	loadedFor = null;
	try {
		const { localStorage } = window;
		const stored = Array.from({ length: localStorage.length }, (_, index) =>
			localStorage.key(index),
		);
		for (const key of stored)
			if (key?.startsWith(PREFIX)) localStorage.removeItem(key);
	} catch (error) {
		console.warn("Dismissed checks were not removed from this device", error);
	}
	for (const listener of listeners) listener();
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
