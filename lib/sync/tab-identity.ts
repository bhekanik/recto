import { isAccountDeleted } from "@/lib/studio/account-storage";

const TAB_ID_KEY = "recto:tab-id";
const LOCK_PREFIX = "recto:tab:";
const ITEM_LOCK_PREFIX = "recto:item:";
const RELOAD_GRACE_MS = 1_000;

/** Slots with this prefix belong to no tab: any tab may offer them. */
export const KEPT_SLOT_PREFIX = "kept-";

let tabId: string | null = null;
let claim: Promise<boolean> | null = null;
let pageIsGone: Promise<void> | null = null;

type LockOutcome = "held" | "taken" | "unavailable";

type ItemHold = {
	granted: Promise<boolean>;
	uses: number;
	letGo: () => void;
};

const forgottenDocuments = new Set<string>();
const forgottenChannel =
	typeof window === "undefined" || typeof BroadcastChannel === "undefined"
		? null
		: new BroadcastChannel("recto:documents-forgotten");
if (forgottenChannel)
	forgottenChannel.onmessage = ({ data }: MessageEvent<unknown>) => {
		if (Array.isArray(data)) dropDocuments(data.map(String));
	};

const itemHolds = new Map<string, ItemHold>();
const replacedSlots = new Map<string, string>();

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
	pageIsGone ??= new Promise((resolve) => {
		window.addEventListener("pagehide", ({ persisted }) => {
			if (!persisted) resolve();
		});
	});
	return pageIsGone;
}

function holdTabLock(locks: LockManager, id: string): Promise<LockOutcome> {
	const signal = graceSignal();
	return new Promise((resolve) => {
		locks
			.request(LOCK_PREFIX + id, { signal }, () => {
				resolve("held");
				return untilPageIsGone();
			})
			.catch(() => resolve(signal.aborted ? "taken" : "unavailable"));
	});
}

function graceSignal(): AbortSignal {
	const giveUp = new AbortController();
	setTimeout(() => giveUp.abort(), RELOAD_GRACE_MS);
	return giveUp.signal;
}

async function claimTab(locks: LockManager): Promise<boolean> {
	const outcome = await holdTabLock(locks, getTabId());
	if (outcome !== "taken") return outcome === "held";
	const retry = await holdTabLock(locks, rememberTabId(crypto.randomUUID()));
	return retry === "held";
}

export function readItem(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

export function writeItem(key: string, value: string): boolean {
	if (isForgotten(key)) return false;
	try {
		localStorage.setItem(key, value);
		return true;
	} catch {
		return false;
	}
}

export function removeItem(key: string): void {
	try {
		localStorage.removeItem(key);
	} catch {
		return;
	}
	dropItem(key);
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

function isForgotten(key: string): boolean {
	const [app, , ...ids] = key.split(":");
	return (
		app === "recto" &&
		ids.some((id) => forgottenDocuments.has(id) || isAccountDeleted(id))
	);
}

function dropDocuments(documentIds: readonly string[]): void {
	for (const id of documentIds) forgottenDocuments.add(id);
	for (const key of storageKeys()) if (isForgotten(key)) removeItem(key);
}

export function forgetDocuments(documentIds: readonly string[]): void {
	dropDocuments(documentIds);
	forgottenChannel?.postMessage(documentIds);
}

/** This tab's key under a document's prefix. */
export function ownSlot(slotPrefix: string): string {
	return slotPrefix + (replacedSlots.get(slotPrefix) ?? getTabId());
}

function holdItem(
	key: string,
	request: (
		run: (lock: Lock | null) => Promise<void> | undefined,
	) => Promise<void>,
): Promise<boolean> {
	const current = itemHolds.get(key);
	if (current) {
		current.uses += 1;
		return current.granted;
	}
	let letGo = () => {};
	const released = new Promise<void>((resolve) => {
		letGo = resolve;
	});
	const granted = new Promise<boolean>((resolve) => {
		const run = (lock: Lock | null) => {
			resolve(lock !== null);
			if (lock === null) return;
			return Promise.race([released, untilPageIsGone()]);
		};
		request(run).then(
			() => resolve(false),
			() => resolve(false),
		);
	});
	const hold: ItemHold = { granted, uses: 1, letGo };
	itemHolds.set(key, hold);
	void granted.then((isHeld) => {
		if (!isHeld && itemHolds.get(key) === hold) itemHolds.delete(key);
	});
	return granted;
}

function holdOwnItem(locks: LockManager, key: string): Promise<boolean> {
	return holdItem(key, async (run) => {
		await locks.request(ITEM_LOCK_PREFIX + key, { signal: graceSignal() }, run);
	});
}

function holdSharedItem(locks: LockManager, key: string): Promise<boolean> {
	return holdItem(key, async (run) => {
		await locks.request(ITEM_LOCK_PREFIX + key, { ifAvailable: true }, run);
	});
}

function holdClosedTabItem(
	locks: LockManager,
	key: string,
	owner: string,
): Promise<boolean> {
	return holdItem(key, async (run) => {
		// Shared, so that looking for one item of a closed tab does not make the
		// tab look open to a look for its next item.
		const probe = { mode: "shared", ifAvailable: true } as const;
		await locks.request(LOCK_PREFIX + owner, probe, (tab) => {
			if (tab === null) return;
			return new Promise<void>((resolve, reject) => {
				locks
					.request(ITEM_LOCK_PREFIX + key, { ifAvailable: true }, (lock) => {
						resolve();
						return run(lock);
					})
					.catch(reject);
			});
		});
	});
}

/** Let other tabs take an item again that this tab held and did not take. */
export function releaseItem(key: string): void {
	const hold = itemHolds.get(key);
	if (!hold) return;
	hold.uses -= 1;
	if (hold.uses === 0) dropItem(key);
}

/** Stop holding an item, however many claims in this tab still count on it. */
export function dropItem(key: string): void {
	itemHolds.get(key)?.letGo();
	itemHolds.delete(key);
}

export function holdsItem(key: string): boolean {
	return itemHolds.has(key);
}

async function holdStoredItem(
	locks: LockManager,
	key: string,
	slotPrefix: string,
): Promise<boolean> {
	if (!key.startsWith(slotPrefix)) return await holdSharedItem(locks, key);
	const owner = key.slice(slotPrefix.length);
	if (owner.startsWith(KEPT_SLOT_PREFIX)) return false;
	if (key === ownSlot(slotPrefix)) {
		if (await holdOwnItem(locks, key)) return true;
		const replacement = crypto.randomUUID();
		replacedSlots.set(slotPrefix, replacement);
		await holdTabLock(locks, replacement);
		return false;
	}
	if (owner === getTabId()) return await holdSharedItem(locks, key);
	return await holdClosedTabItem(locks, key, owner);
}

/**
 * Claim what this tab may take for one document, as key and value, or null when
 * the browser cannot say which tabs are open: its own item, items of closed
 * tabs, and the item under `sharedKey`. No other tab can claim an item until
 * this one releases it, removes it, or closes. An open tab can still write its
 * own item, so take one only while its value is the one listed here.
 */
export async function claimItems(
	slotPrefix: string,
	sharedKey?: string,
): Promise<ReadonlyMap<string, string> | null> {
	const locks = lockManager();
	if (locks === null) return null;
	claim ??= claimTab(locks);
	if (!(await claim)) return null;
	const claimed = await Promise.all(
		storageKeys()
			.filter((key) => key === sharedKey || key.startsWith(slotPrefix))
			.map(async (key): Promise<[string, string] | null> => {
				if (!(await holdStoredItem(locks, key, slotPrefix))) return null;
				const value = readItem(key);
				if (value !== null) return [key, value];
				releaseItem(key);
				return null;
			}),
	);
	return new Map(claimed.filter((item) => item !== null));
}
