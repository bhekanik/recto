import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryStorage } from "./memory-storage";

const DOC_ID = "doc1";

function fakeLocks() {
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

async function openTab(tabId: string) {
	vi.resetModules();
	window.sessionStorage.setItem("recto:tab-id", tabId);
	const buffer = await import("./draft-buffer");
	const { findLiveTabs, getTabId } = await import("./tab-identity");
	const claim = findLiveTabs();
	await vi.advanceTimersByTimeAsync(1_000);
	const liveTabs = await claim;
	return {
		...buffer,
		tabId: getTabId(),
		recover: async () => {
			const live = await findLiveTabs();
			return buffer.takeRecoverableDrafts(DOC_ID, live, false);
		},
		liveTabs,
	};
}

describe("drafts kept per tab", () => {
	let locks: ReturnType<typeof fakeLocks>;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal("localStorage", createMemoryStorage());
		window.sessionStorage.clear();
		locks = fakeLocks();
		vi.stubGlobal("navigator", { locks });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("never overwrites or takes the draft of a tab that is still open", async () => {
		const a = await openTab("a");
		a.saveDraft(DOC_ID, "Tab A's sentence.", "from-a");
		const b = await openTab("b");
		b.saveDraft(DOC_ID, "Tab B's words.", "from-b");

		expect((await b.recover()).current?.markdown).toBe("Tab B's words.");
		expect((await b.recover()).kept).toEqual([]);
		expect(a.loadDraft(DOC_ID)?.markdown).toBe("Tab A's sentence.");
	});

	it("recovers every closed tab's draft and leaves nothing behind", async () => {
		const a = await openTab("a");
		a.saveDraft(DOC_ID, "Tab A's sentence.", "from-a");
		const b = await openTab("b");
		vi.advanceTimersByTime(1);
		b.saveDraft(DOC_ID, "Tab B's words.", "from-b");
		locks.closeTab("a");
		locks.closeTab("b");

		const c = await openTab("c");
		const { current, kept } = await c.recover();
		expect(current?.markdown).toBe("Tab B's words.");
		expect(kept.map((draft) => draft.markdown)).toEqual(["Tab A's sentence."]);

		c.clearDraft(DOC_ID);
		c.releaseKeptDraft(DOC_ID, "from-a");
		expect(window.localStorage.length).toBe(0);
	});

	it("gives a duplicated tab a slot of its own", async () => {
		const a = await openTab("a");
		a.saveDraft(DOC_ID, "Tab A's sentence.", "from-a");
		const copy = await openTab("a");
		expect(copy.tabId).not.toBe("a");
		expect((await copy.recover()).current).toBeNull();
		expect(a.loadDraft(DOC_ID)?.markdown).toBe("Tab A's sentence.");
	});

	it("keeps the tab's id, and so its draft, when the browser refuses the lock", async () => {
		const a = await openTab("a");
		a.saveDraft(DOC_ID, "Tab A's sentence.", "from-a");
		vi.stubGlobal("navigator", {
			locks: {
				request: async () => {
					throw new DOMException("not allowed", "SecurityError");
				},
			},
		});

		const reloaded = await openTab("a");
		expect(reloaded.tabId).toBe("a");
		expect((await reloaded.recover()).current?.markdown).toBe(
			"Tab A's sentence.",
		);
	});

	it("lets a reload take over the tab as soon as the old page goes", async () => {
		await openTab("a");
		window.dispatchEvent(
			new PageTransitionEvent("pagehide", { persisted: false }),
		);
		expect((await openTab("a")).tabId).toBe("a");
	});

	describe("a draft stored by the version before tabs had slots", () => {
		const LEGACY_KEY = `recto:draft:${DOC_ID}`;
		const WEEK_MS = 7 * 24 * 60 * 60 * 1_000;

		function saveFromOldVersion(markdown: string, projectionId?: string) {
			window.localStorage.setItem(
				LEGACY_KEY,
				JSON.stringify({ markdown, updatedAt: Date.now(), projectionId }),
			);
		}

		it("comes back once and is left for the old tab, which may still be open", async () => {
			saveFromOldVersion("Old format.");
			const a = await openTab("a");
			expect((await a.recover()).current?.markdown).toBe("Old format.");
			expect(a.loadDraft(DOC_ID)?.markdown).toBe("Old format.");
			expect(window.localStorage.getItem(LEGACY_KEY)).not.toBeNull();

			a.clearDraft(DOC_ID);
			const b = await openTab("b");
			expect(await b.recover()).toEqual({ current: null, kept: [] });

			saveFromOldVersion("Old format, and one more line.", "typed-later");
			expect((await b.recover()).current?.markdown).toBe(
				"Old format, and one more line.",
			);
		});

		it("is removed a week after it came back", async () => {
			saveFromOldVersion("Old format.");
			const a = await openTab("a");
			await a.recover();
			a.clearDraft(DOC_ID);

			vi.advanceTimersByTime(WEEK_MS);
			expect(await a.recover()).toEqual({ current: null, kept: [] });
			expect(window.localStorage.length).toBe(0);
		});
	});

	it("never overwrites or clears a kept draft that storage has no room to move", async () => {
		const a = await openTab("a");
		a.saveDraft(DOC_ID, "Text from another branch.", "branched");
		const { current } = await a.recover();
		const setItem = window.localStorage.setItem;
		window.localStorage.setItem = (key, value) => {
			if (key.includes(":kept-")) throw new DOMException("full");
			setItem(key, value);
		};

		expect(current && a.keepDraftAside(DOC_ID, current)).toBe(false);
		expect(a.saveDraft(DOC_ID, "Typed since.", "typed-since")).toBe(false);
		a.clearDraft(DOC_ID);
		const reloaded = await openTab("b");
		locks.closeTab("a");
		expect((await reloaded.recover()).current?.markdown).toBe(
			"Text from another branch.",
		);

		a.releaseKeptDraft(DOC_ID, "branched");
		expect(a.saveDraft(DOC_ID, "Typed since.", "typed-since")).toBe(true);
	});
});
