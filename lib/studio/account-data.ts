import { forgetDocuments } from "@/lib/sync/tab-identity";
import { closeAccountStorage, writeAccountItem } from "./account-storage";
import { SETTINGS_STORAGE_KEY } from "./appearance";

export const SETTINGS_DIRTY_STORAGE_KEY = "recto:settings-dirty";

export const accountSettingsKey = (userId: string) =>
	`recto:account-settings:${userId}`;

export type AccountSettings = { json: string; unsent: string[] };

const ownDocumentsKey = (userId: string) => `recto:own-documents:${userId}`;

const ownDocuments = new Map<string, string[]>();

function stringsIn(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
}

function readItem(key: string): unknown {
	try {
		return JSON.parse(window.localStorage.getItem(key) ?? "null");
	} catch {
		return null;
	}
}

export function readAccountSettings(userId: string): AccountSettings | null {
	const stored = readItem(accountSettingsKey(userId));
	if (!stored || typeof stored !== "object") return null;
	const { json, unsent } = stored as Record<string, unknown>;
	return typeof json === "string" ? { json, unsent: stringsIn(unsent) } : null;
}

export function writeAccountSettings(
	userId: string,
	settings: AccountSettings,
): void {
	writeAccountItem(
		userId,
		accountSettingsKey(userId),
		JSON.stringify(settings),
	);
}

export function takeUnsentWithoutAccount(): string[] {
	const unsent = stringsIn(readItem(SETTINGS_DIRTY_STORAGE_KEY));
	try {
		window.localStorage.removeItem(SETTINGS_DIRTY_STORAGE_KEY);
	} catch (error) {
		console.warn("Settings are not saved on this device", error);
	}
	return unsent;
}

function knownOwnDocuments(userId: string): string[] {
	return [
		...stringsIn(readItem(ownDocumentsKey(userId))),
		...(ownDocuments.get(userId) ?? []),
	];
}

export function rememberOwnDocuments(
	userId: string,
	documentIds: readonly string[],
): void {
	const known = [...new Set([...knownOwnDocuments(userId), ...documentIds])];
	ownDocuments.set(userId, known);
	writeAccountItem(userId, ownDocumentsKey(userId), JSON.stringify(known));
}

export function forgetAccount(userId: string): void {
	const documentIds = knownOwnDocuments(userId);
	closeAccountStorage(userId);
	ownDocuments.delete(userId);
	forgetDocuments(documentIds);
	try {
		for (const key of [SETTINGS_STORAGE_KEY, SETTINGS_DIRTY_STORAGE_KEY])
			window.localStorage.removeItem(key);
	} catch (error) {
		console.warn("Settings were not removed from this device", error);
	}
}
