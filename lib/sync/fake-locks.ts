type Mode = "exclusive" | "shared";

type Options = { mode?: Mode; signal?: AbortSignal; ifAvailable?: boolean };

type Run = (lock: { name: string } | null) => Promise<void> | undefined;

type Holder = { mode: Mode; end: () => void };

type Waiter = { mode: Mode; grant: () => void };

export function fakeLocks() {
	const held = new Map<string, Set<Holder>>();
	const waiting = new Map<string, Waiter[]>();
	const holders = (name: string) => held.get(name) ?? new Set<Holder>();
	const isFree = (name: string, mode: Mode) =>
		[...holders(name)].every(
			(holder) => mode === "shared" && holder.mode === "shared",
		);
	const grantNext = (name: string) => {
		const queue = waiting.get(name) ?? [];
		while (queue[0] && isFree(name, queue[0].mode)) queue.shift()?.grant();
	};
	return {
		request(
			name: string,
			{ mode = "exclusive", signal, ifAvailable }: Options,
			run: Run,
		) {
			return new Promise((resolve, reject) => {
				const grant = () => {
					const holder: Holder = {
						mode,
						end: () => {
							if (held.get(name)?.delete(holder)) grantNext(name);
						},
					};
					held.set(name, holders(name).add(holder));
					void Promise.resolve(run({ name })).then((value) => {
						holder.end();
						resolve(value);
					}, reject);
				};
				const queue = waiting.get(name) ?? [];
				if (queue.length === 0 && isFree(name, mode)) return grant();
				if (ifAvailable) return resolve(run(null));
				const waiter = { mode, grant };
				queue.push(waiter);
				waiting.set(name, queue);
				signal?.addEventListener("abort", () => {
					const place = queue.indexOf(waiter);
					if (place === -1) return;
					queue.splice(place, 1);
					reject(new DOMException("gave up", "AbortError"));
				});
			});
		},
		closeTab(tabId: string, ...itemKeys: string[]) {
			const names = itemKeys.map((key) => `recto:item:${key}`);
			for (const name of [...names, `recto:tab:${tabId}`]) {
				for (const holder of [...holders(name)]) holder.end();
			}
		},
		isHeld(name: string) {
			return holders(name).size > 0;
		},
	};
}
