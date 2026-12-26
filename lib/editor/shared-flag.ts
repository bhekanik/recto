import { useSyncExternalStore } from "react";

export type SharedFlag = {
	get: () => boolean;
	set: (value: boolean) => void;
	subscribe: (listener: () => void) => () => void;
};

/**
 * A setting that editor chrome outside the studio's React tree follows. The
 * studio sets it; {@link useSharedFlag} draws the chrome again when it changes.
 */
export function createSharedFlag(): SharedFlag {
	let current = false;
	const listeners = new Set<() => void>();
	return {
		get: () => current,
		set(value) {
			if (value === current) return;
			current = value;
			for (const listener of listeners) listener();
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

export function useSharedFlag(flag: SharedFlag): boolean {
	return useSyncExternalStore(flag.subscribe, flag.get, () => false);
}
