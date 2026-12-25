const TAB_ID_KEY = "recto:tab-id";
const LOCK_PREFIX = "recto:tab:";
const RELOAD_GRACE_MS = 1_000;

let tabId: string | null = null;
let claim: Promise<boolean> | null = null;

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

function holdTabLock(locks: LockManager, id: string): Promise<boolean> {
	const giveUp = new AbortController();
	const timer = setTimeout(() => giveUp.abort(), RELOAD_GRACE_MS);
	return new Promise((resolve) => {
		locks
			.request(LOCK_PREFIX + id, { signal: giveUp.signal }, () => {
				clearTimeout(timer);
				resolve(true);
				return new Promise<never>(() => {});
			})
			.catch(() => {
				clearTimeout(timer);
				resolve(false);
			});
	});
}

async function claimTab(locks: LockManager): Promise<boolean> {
	if (await holdTabLock(locks, getTabId())) return true;
	return holdTabLock(locks, rememberTabId(crypto.randomUUID()));
}

export async function findLiveTabs(): Promise<ReadonlySet<string> | null> {
	const locks = lockManager();
	if (locks === null) return null;
	claim ??= claimTab(locks);
	if (!(await claim)) return null;
	try {
		const { held = [] } = await locks.query();
		return new Set(
			held.flatMap(({ name }) =>
				name?.startsWith(LOCK_PREFIX) ? [name.slice(LOCK_PREFIX.length)] : [],
			),
		);
	} catch {
		return null;
	}
}
