const TAB_ID_KEY = "recto:tab-id";
const LOCK_PREFIX = "recto:tab:";
const RELOAD_GRACE_MS = 1_000;

let tabId: string | null = null;
let claim: Promise<boolean> | null = null;

type LockOutcome = "held" | "taken" | "unavailable";

function rememberTabId(id: string): string {
	tabId = id;
	try {
		sessionStorage.setItem(TAB_ID_KEY, id);
	} catch {
		return id;
	}
	return id;
}

export function getTabId(): string {
	if (tabId !== null) return tabId;
	try {
		const stored = sessionStorage.getItem(TAB_ID_KEY);
		if (stored) {
			tabId = stored;
			return stored;
		}
	} catch {
		return rememberTabId(crypto.randomUUID());
	}
	return rememberTabId(crypto.randomUUID());
}

function lockManager(): LockManager | null {
	if (typeof navigator === "undefined") return null;
	return navigator.locks ?? null;
}

export function canDetectLiveTabs(): boolean {
	return lockManager() !== null;
}

function untilPageIsGone(): Promise<void> {
	return new Promise((resolve) => {
		window.addEventListener("pagehide", ({ persisted }) => {
			if (!persisted) resolve();
		});
	});
}

function holdTabLock(locks: LockManager, id: string): Promise<LockOutcome> {
	const giveUp = new AbortController();
	const timer = setTimeout(() => giveUp.abort(), RELOAD_GRACE_MS);
	return new Promise((resolve) => {
		locks
			.request(LOCK_PREFIX + id, { signal: giveUp.signal }, () => {
				clearTimeout(timer);
				resolve("held");
				return untilPageIsGone();
			})
			.catch(() => {
				clearTimeout(timer);
				resolve(giveUp.signal.aborted ? "taken" : "unavailable");
			});
	});
}

async function claimTab(locks: LockManager): Promise<boolean> {
	const outcome = await holdTabLock(locks, getTabId());
	if (outcome !== "taken") return outcome === "held";
	const retry = await holdTabLock(locks, rememberTabId(crypto.randomUUID()));
	return retry === "held";
}

export function storageKeys(): string[] {
	try {
		return Array.from({ length: localStorage.length }, (_, index) =>
			localStorage.key(index),
		).filter((key) => key !== null);
	} catch {
		return [];
	}
}

/**
 * What closed tabs left in storage, as key and value, or null when that cannot
 * be known. Storage is read before the browser is asked which tabs are open, so
 * an item written since then has another value, or is not listed. Take an item
 * only while its value is still the one listed here.
 */
export async function findClosedTabItems(): Promise<ReadonlyMap<
	string,
	string
> | null> {
	const locks = lockManager();
	if (locks === null) return null;
	claim ??= claimTab(locks);
	if (!(await claim)) return null;
	try {
		const items = storageKeys().map((key) => [key, localStorage.getItem(key)]);
		const { held = [] } = await locks.query();
		const open = new Set(held.map(({ name }) => name));
		return new Map(
			items.filter(
				(item): item is [string, string] =>
					item[0] != null &&
					item[1] != null &&
					!open.has(LOCK_PREFIX + item[0].slice(item[0].lastIndexOf(":") + 1)),
			),
		);
	} catch {
		return null;
	}
}
