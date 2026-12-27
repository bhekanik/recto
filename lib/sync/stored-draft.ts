import type { DraftRecord } from "./draft-buffer";
import { getTabId, readItem, storageKeys } from "./tab-identity";

export const DRAFT_PREFIX = "recto:draft:";

export function readDraft(key: string): DraftRecord | null {
	const raw = readItem(key);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as DraftRecord | null;
		return typeof parsed?.markdown === "string" ? parsed : null;
	} catch {
		return null;
	}
}

export function hasDraftInThisTab(): boolean {
	const ownSuffix = `:${getTabId()}`;
	return storageKeys().some(
		(key) =>
			key.startsWith(DRAFT_PREFIX) &&
			key.endsWith(ownSuffix) &&
			readDraft(key) !== null,
	);
}
