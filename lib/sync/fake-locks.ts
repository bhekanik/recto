type Run = (lock: { name: string } | null) => Promise<void> | undefined;

export function fakeLocks() {
	const held = new Map<string, () => void>();
	const waiting = new Map<string, Array<() => void>>();
	return {
		request(
			name: string,
			{ signal, ifAvailable }: { signal?: AbortSignal; ifAvailable?: boolean },
			run: Run,
		) {
			return new Promise((resolve, reject) => {
				const grant = () => {
					const end = () => {
						if (held.get(name) !== end) return;
						held.delete(name);
						waiting.get(name)?.shift()?.();
					};
					held.set(name, end);
					void Promise.resolve(run({ name })).then((value) => {
						end();
						resolve(value);
					}, reject);
				};
				if (!held.has(name)) return grant();
				if (ifAvailable) return resolve(run(null));
				waiting.set(name, [...(waiting.get(name) ?? []), grant]);
				signal?.addEventListener("abort", () => {
					waiting.set(
						name,
						(waiting.get(name) ?? []).filter((queued) => queued !== grant),
					);
					reject(new DOMException("gave up", "AbortError"));
				});
			});
		},
		closeTab(tabId: string, ...itemKeys: string[]) {
			for (const key of itemKeys) held.get(`recto:item:${key}`)?.();
			held.get(`recto:tab:${tabId}`)?.();
		},
	};
}
