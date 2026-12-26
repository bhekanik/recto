"use client";

import { useSyncExternalStore } from "react";

export type LazyModule<T> = {
	get: () => T | null;
	load: () => Promise<T>;
	subscribe: (listener: () => void) => () => void;
};

export function lazyModule<T>(importModule: () => Promise<T>): LazyModule<T> {
	const listeners = new Set<() => void>();
	let loaded: T | null = null;
	let loading: Promise<T> | null = null;

	const load = async (): Promise<T> => {
		try {
			loaded = await importModule();
		} catch (error) {
			loading = null;
			throw error;
		}
		for (const listener of listeners) listener();
		return loaded;
	};

	return {
		get: () => loaded,
		load: () => {
			loading ??= load();
			return loading;
		},
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

export function useLazyModule<T>(module: LazyModule<T>): T | null {
	return useSyncExternalStore(module.subscribe, module.get, () => null);
}
