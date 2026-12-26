import { forgetDismissed } from "@/lib/proofing/dismissed";
import { SETTINGS_STORAGE_KEY } from "./appearance";

export const SETTINGS_DIRTY_STORAGE_KEY = "recto:settings-dirty";

export const accountSettingsKey = (userId: string) =>
	`recto:account-settings:${userId}`;

export type AccountSettings = { json: string; unsent: string[] };

function unsentIn(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((key): key is string => typeof key === "string")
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
	return typeof json === "string" ? { json, unsent: unsentIn(unsent) } : null;
}

export function writeAccountSettings(
	userId: string,
	settings: AccountSettings,
): void {
	try {
		window.localStorage.setItem(
			accountSettingsKey(userId),
			JSON.stringify(settings),
		);
	} catch (error) {
		console.warn("Settings are not saved on this device", error);
	}
}

export function takeUnsentWithoutAccount(): string[] {
	const unsent = unsentIn(readItem(SETTINGS_DIRTY_STORAGE_KEY));
	try {
		window.localStorage.removeItem(SETTINGS_DIRTY_STORAGE_KEY);
	} catch (error) {
		console.warn("Settings are not saved on this device", error);
	}
	return unsent;
}

export function forgetAccount(userId: string): void {
	forgetDismissed(userId);
	try {
		for (const key of [
			SETTINGS_STORAGE_KEY,
			SETTINGS_DIRTY_STORAGE_KEY,
			accountSettingsKey(userId),
		])
			window.localStorage.removeItem(key);
	} catch (error) {
		console.warn("Settings were not removed from this device", error);
	}
}
