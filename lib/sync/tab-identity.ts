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
 * The tabs that may still be open, or null when that cannot be known. A key
 * written while the browser was answering may belong to a tab that opened
 * after its answer, so that tab counts as open too.
 */
export async function findLiveTabs(): Promise<ReadonlySet<string> | null> {
	const locks = lockManager();
	if (locks === null) return null;
	claim ??= claimTab(locks);
	if (!(await claim)) return null;
	try {
		const keysBefore = new Set(storageKeys());
		const { held = [] } = await locks.query();
		const newOwners = storageKeys()
			.filter((key) => !keysBefore.has(key))
			.map((key) => key.slice(key.lastIndexOf(":") + 1));
		return new Set([
			...newOwners,
			...held.flatMap(({ name }) =>
				name?.startsWith(LOCK_PREFIX) ? [name.slice(LOCK_PREFIX.length)] : [],
			),
		]);
	} catch {
		return null;
	}
}
