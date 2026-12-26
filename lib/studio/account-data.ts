import { forgetDismissed } from "@/lib/proofing/dismissed";
import { SETTINGS_STORAGE_KEY } from "./appearance";
import { SETTINGS_OWNER_STORAGE_KEY } from "./device-owner";

export { SETTINGS_OWNER_STORAGE_KEY };

export const SETTINGS_DIRTY_STORAGE_KEY = "recto:settings-dirty";

export function claimDevice(userId: string): { wasAnotherAccount: boolean } {
	try {
		const owner = window.localStorage.getItem(SETTINGS_OWNER_STORAGE_KEY);
		if (owner === userId) return { wasAnotherAccount: false };
		window.localStorage.setItem(SETTINGS_OWNER_STORAGE_KEY, userId);
		if (owner === null) return { wasAnotherAccount: false };
	} catch (error) {
		console.warn("Settings are not saved on this device", error);
		return { wasAnotherAccount: false };
	}
	forgetDismissed();
	return { wasAnotherAccount: true };
}

export function forgetAccount(): void {
	forgetDismissed();
	try {
		for (const key of [
			SETTINGS_STORAGE_KEY,
			SETTINGS_DIRTY_STORAGE_KEY,
			SETTINGS_OWNER_STORAGE_KEY,
		])
			window.localStorage.removeItem(key);
	} catch (error) {
		console.warn("Settings were not removed from this device", error);
	}
}
