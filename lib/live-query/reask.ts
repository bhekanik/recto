import { useCallback, useSyncExternalStore } from "react";

type Asking = {
	count: number;
	isResting: boolean;
	error: Error | null;
};

const IDLE: Asking = { count: 0, isResting: false, error: null };
const FIRST_DELAY_MS = 1_000;
const LONGEST_DELAY_MS = 60_000;

const askings = new Map<string, Asking>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Map<string, Set<() => void>>();

function set(key: string, asking: Asking | null): void {
	if (asking) askings.set(key, asking);
	else askings.delete(key);
	for (const listener of listeners.get(key) ?? []) listener();
}

function stopTimer(key: string): void {
	clearTimeout(timers.get(key));
	timers.delete(key);
}

function subscribe(key: string, listener: () => void): () => void {
	const readers = listeners.get(key) ?? new Set();
	listeners.set(key, readers.add(listener));
	return () => {
		readers.delete(listener);
		if (readers.size > 0) return;
		stopTimer(key);
		listeners.delete(key);
		askings.delete(key);
	};
}

export function askAgain(key: string): void {
	const { count, isResting, error } = askings.get(key) ?? IDLE;
	if (isResting) return;
	stopTimer(key);
	set(key, { count: count + 1, isResting: true, error });
	setTimeout(() => {
		if (!askings.has(key)) return;
		set(key, { count: count + 1, isResting: false, error });
	}, 0);
}

export function reportFailure(
	key: string,
	error: Error,
	isRefused: boolean,
): void {
	const asking = askings.get(key) ?? IDLE;
	if (asking.isResting || timers.has(key)) return;
	if (!asking.error) set(key, { ...asking, error });
	if (isRefused) return;
	const delay = Math.min(FIRST_DELAY_MS * 2 ** asking.count, LONGEST_DELAY_MS);
	timers.set(
		key,
		setTimeout(() => askAgain(key), delay),
	);
}

export function reportAnswer(key: string): void {
	if (!askings.has(key)) return;
	stopTimer(key);
	set(key, null);
}

export function useAsking(key: string | null): Asking {
	const listen = useCallback(
		(listener: () => void) =>
			key === null ? () => {} : subscribe(key, listener),
		[key],
	);
	const read = () => (key === null ? IDLE : (askings.get(key) ?? IDLE));
	return useSyncExternalStore(listen, read, () => IDLE);
}

export const isStuck = ({ count, error }: Asking) =>
	error !== null && count >= 2;
