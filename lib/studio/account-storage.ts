const CHANNEL = "recto:account-deleted";

const deleted = new Set<string>();
const listeners = new Set<() => void>();

function removeItemsOf(userId: string): void {
	try {
		const { localStorage } = window;
		const keys = Array.from({ length: localStorage.length }, (_, index) =>
			localStorage.key(index),
		);
		for (const key of keys)
			if (key?.split(":").includes(userId)) localStorage.removeItem(key);
	} catch (error) {
		console.warn("Settings were not removed from this device", error);
	}
}

function close(userId: string): void {
	deleted.add(userId);
	removeItemsOf(userId);
	for (const listener of listeners) listener();
}

const channel =
	typeof window === "undefined" || typeof BroadcastChannel === "undefined"
		? null
		: new BroadcastChannel(CHANNEL);
if (channel)
	channel.onmessage = ({ data }: MessageEvent<unknown>) => {
		if (typeof data === "string") close(data);
	};

export function closeAccountStorage(userId: string): void {
	close(userId);
	channel?.postMessage(userId);
}

export function isAccountDeleted(userId: string | null | undefined): boolean {
	return !!userId && deleted.has(userId);
}

export function onAccountDeleted(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function writeAccountItem(
	userId: string,
	key: string,
	value: string | null,
): void {
	if (deleted.has(userId)) return;
	try {
		if (value === null) window.localStorage.removeItem(key);
		else window.localStorage.setItem(key, value);
	} catch (error) {
		console.warn("Not saved on this device", error);
	}
}
