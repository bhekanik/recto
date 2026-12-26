export const SETTINGS_OWNER_STORAGE_KEY = "recto:settings-owner";

export function readDeviceOwner(): string | null {
	try {
		return window.localStorage.getItem(SETTINGS_OWNER_STORAGE_KEY);
	} catch {
		return null;
	}
}
