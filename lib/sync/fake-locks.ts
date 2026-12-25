export function fakeLocks() {
	const held = new Map<string, () => void>();
	const waiting = new Map<string, Array<() => void>>();
	return {
		request(
			name: string,
			{ signal }: { signal: AbortSignal },
			run: () => Promise<unknown>,
		) {
			return new Promise((_resolve, reject) => {
				const grant = () => {
					held.set(name, () => {
						held.delete(name);
						waiting.get(name)?.shift()?.();
					});
					void run().then(() => held.get(name)?.());
				};
				if (!held.has(name)) return grant();
				waiting.set(name, [...(waiting.get(name) ?? []), grant]);
				signal.addEventListener("abort", () => {
					waiting.set(
						name,
						(waiting.get(name) ?? []).filter((queued) => queued !== grant),
					);
					reject(new DOMException("gave up", "AbortError"));
				});
			});
		},
		query: async () => ({
			held: [...held.keys()].map((name) => ({ name })),
		}),
		closeTab: (tabId: string) => held.get(`recto:tab:${tabId}`)?.(),
	};
}
