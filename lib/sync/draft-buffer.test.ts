import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeLocks } from "./fake-locks";
import { createMemoryStorage } from "./memory-storage";

const DOC_ID = "doc1";

async function openTab(tabId: string) {
	vi.resetModules();
	window.sessionStorage.setItem("recto:tab-id", tabId);
	const buffer = await import("./draft-buffer");
	const { getTabId, releaseItem } = await import("./tab-identity");
	const claim = buffer.claimDrafts(DOC_ID);
	await vi.advanceTimersByTimeAsync(1_000);
	for (const key of (await claim)?.keys() ?? []) releaseItem(key);
	return {
		...buffer,
		tabId: getTabId(),
		recover: async () => {
			const left = await buffer.claimDrafts(DOC_ID);
			return buffer.takeRecoverableDrafts(DOC_ID, left, false);
		},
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

	it("lets no open tab keep a draft again after its account is deleted", async () => {
		const a = await openTab("a");
		const b = await openTab("b");
		b.saveDraft(DOC_ID, "Tab B's words.", "from-b");
		const { forgetDocuments } = await import("./tab-identity");
		forgetDocuments([DOC_ID]);
		expect(b.saveDraft(DOC_ID, "Tab B's later words.", "from-b")).toBe(false);
		await vi.waitFor(() =>
			expect(a.saveDraft(DOC_ID, "Tab A's words.", "from-a")).toBe(false),
		);
		expect(b.loadDraft(DOC_ID)).toBeNull();
	});

	it("lets no open tab keep a reviewer's suggestion again after their account is deleted", async () => {
		const a = await openTab("a");
		const { closeAccountStorage } = await import(
			"@/lib/studio/account-storage"
		);
		const scope = `review:user_1:${DOC_ID}`;
		a.saveDraft(scope, "Suggested words.", "from-a");
		closeAccountStorage("user_1");
		expect(a.saveDraft(scope, "Later words.", "from-a")).toBe(false);
		expect(a.saveDraft(`review:user_2:${DOC_ID}`, "Words.", "from-a")).toBe(
			true,
		);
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

	it("leaves a draft that its tab wrote again after a reload", async () => {
		const a = await openTab("a");
		a.saveDraft(DOC_ID, "Before the reload.", "from-a");
		const b = await openTab("b");
		locks.closeTab("a");
		const claimed = await b.claimDrafts(DOC_ID);
		a.saveDraft(DOC_ID, "After the reload.", "from-a-2");
		expect(b.takeRecoverableDrafts(DOC_ID, claimed, false).current).toBeNull();
		expect(a.loadDraft(DOC_ID)?.markdown).toBe("After the reload.");
	});

	it("gives a draft to one tab only when its own tab reloads without typing", async () => {
		const a = await openTab("a");
		a.saveDraft(DOC_ID, "Unsaved.", "from-a");
		const b = await openTab("b");
		locks.closeTab("a");
		const claimed = await b.claimDrafts(DOC_ID);
		const reloaded = await openTab("a");
		const recovering = reloaded.recover();
		const taken = b.takeRecoverableDrafts(DOC_ID, claimed, false);

		expect(taken.current?.markdown).toBe("Unsaved.");
		expect(await recovering).toEqual({ current: null, kept: [] });
		expect(reloaded.tabId).toBe("a");
	});

	it("leaves a draft with its own tab once that tab claimed it", async () => {
		const a = await openTab("a");
		a.saveDraft(DOC_ID, "Unsaved.", "from-a");
		locks.closeTab("a");
		const reloaded = await openTab("a");
		const b = await openTab("b");

		expect((await b.recover()).current).toBeNull();
		expect((await reloaded.recover()).current?.markdown).toBe("Unsaved.");
	});

	it("writes to another slot while a tab holds the item in its own", async () => {
		const a = await openTab("a");
		a.saveDraft(DOC_ID, "Unsaved.", "from-a");
		const b = await openTab("b");
		locks.closeTab("a");
		await b.claimDrafts(DOC_ID);
		const reloaded = await openTab("a");
		const recovering = reloaded.recover();
		await vi.advanceTimersByTimeAsync(1_000);

		expect((await recovering).current).toBeNull();
		reloaded.saveDraft(DOC_ID, "Typed since.", "from-a-2");
		expect(a.loadDraft(DOC_ID)?.markdown).toBe("Unsaved.");
		expect(reloaded.loadDraft(DOC_ID)?.markdown).toBe("Typed since.");
	});

	describe("a closed tab's draft that storage has no room to move", () => {
		const CLOSED_KEY = `recto:draft:${DOC_ID}:closed`;
		let setItem: Storage["setItem"];

		beforeEach(async () => {
			const closed = await openTab("closed");
			closed.saveDraft(DOC_ID, "Unsaved.", "from-closed");
			locks.closeTab("closed");
			setItem = window.localStorage.setItem;
			window.localStorage.setItem = (key, value) => {
				if (window.localStorage.getItem(key) === null) {
					throw new DOMException("full", "QuotaExceededError");
				}
				setItem(key, value);
			};
		});

		it("is edited in place, and no other tab takes it", async () => {
			const a = await openTab("a");
			expect((await a.recover()).current?.markdown).toBe("Unsaved.");
			expect(a.saveDraft(DOC_ID, "Unsaved, edited.", "from-a")).toBe(true);
			expect((await a.recover()).current?.markdown).toBe("Unsaved, edited.");
			const b = await openTab("b");
			expect((await b.recover()).current).toBeNull();
			expect(a.loadDraft(DOC_ID)?.markdown).toBe("Unsaved, edited.");

			window.localStorage.setItem = setItem;
			expect(a.saveDraft(DOC_ID, "Moved.", "from-a-2")).toBe(true);
			expect(window.localStorage.getItem(CLOSED_KEY)).toBeNull();
			a.clearDraft(DOC_ID);
			expect(window.localStorage.length).toBe(0);
		});

		it("keeps one id from recovery to the server's answer, even without a stored one", async () => {
			window.localStorage.setItem = setItem;
			window.localStorage.setItem(
				CLOSED_KEY,
				JSON.stringify({ markdown: "Undated.", updatedAt: 7 }),
			);
			window.localStorage.setItem = () => {
				throw new DOMException("full", "QuotaExceededError");
			};
			const a = await openTab("a");
			const { current } = await a.recover();
			expect(current?.markdown).toBe("Undated.");
			expect(a.loadDraft(DOC_ID)?.projectionId).toBe(current?.projectionId);
		});

		it("stays when the writer sets it aside, until the server has it", async () => {
			const a = await openTab("a");
			const { current } = await a.recover();
			expect(current && a.keepDraftAside(DOC_ID, current)).toBe(true);
			a.clearDraft(DOC_ID);
			expect(window.localStorage.getItem(CLOSED_KEY)).toContain("Unsaved.");
			a.releaseKeptDraft(DOC_ID, "from-closed");
			expect(window.localStorage.length).toBe(0);
		});

		it("stays when newer text is typed before it is read", async () => {
			const a = await openTab("a");
			const claimed = await a.claimDrafts(DOC_ID);
			const { kept } = a.takeRecoverableDrafts(DOC_ID, claimed, true);
			expect(kept.map(({ markdown }) => markdown)).toEqual(["Unsaved."]);
			a.clearDraft(DOC_ID);
			expect(window.localStorage.getItem(CLOSED_KEY)).toContain("Unsaved.");
		});
	});

	it("recovers the drafts of two documents that one closed tab had open", async () => {
		const closed = await openTab("closed");
		closed.saveDraft(DOC_ID, "In the first pane.", "first");
		closed.saveDraft("doc2", "In the second pane.", "second");
		locks.closeTab("closed");

		const a = await openTab("a");
		const both = [DOC_ID, "doc2"].map(async (id) => {
			const claimed = await a.claimDrafts(id);
			return a.takeRecoverableDrafts(id, claimed, false).current?.markdown;
		});
		expect(await Promise.all(both)).toEqual([
			"In the first pane.",
			"In the second pane.",
		]);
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

			b.clearDraft(DOC_ID);
			vi.advanceTimersByTime(WEEK_MS);
			expect(await b.recover()).toEqual({ current: null, kept: [] });
			expect(window.localStorage.length).toBe(0);
		});

		describe("that storage has no room to copy", () => {
			let hasRoomFor: (key: string) => boolean;

			beforeEach(() => {
				saveFromOldVersion("Old format.", "old");
				const setItem = window.localStorage.setItem;
				window.localStorage.setItem = (key, value) => {
					if (!hasRoomFor(key)) throw new DOMException("full");
					setItem(key, value);
				};
			});

			it("goes to one tab, which can set it aside and save new text", async () => {
				hasRoomFor = () => false;
				const a = await openTab("a");
				const b = await openTab("b");
				const { current } = await a.recover();
				expect(current?.markdown).toBe("Old format.");
				expect(await b.recover()).toEqual({ current: null, kept: [] });

				expect(current && a.keepDraftAside(DOC_ID, current)).toBe(true);
				hasRoomFor = (key) => key.endsWith(":a");
				expect(a.saveDraft(DOC_ID, "New.", "new")).toBe(true);
				expect(window.localStorage.getItem(LEGACY_KEY)).toContain(
					"Old format.",
				);
			});

			it("is not offered again once its text is saved", async () => {
				hasRoomFor = () => false;
				const a = await openTab("a");
				await a.recover();
				hasRoomFor = () => true;
				a.clearDraft(DOC_ID);
				const b = await openTab("b");
				expect(await b.recover()).toEqual({ current: null, kept: [] });
				await vi.advanceTimersByTimeAsync(0);
				expect(locks.isHeld(`recto:item:${LEGACY_KEY}`)).toBe(false);
			});

			it("stays with the tab that copied it when the note about that fails", async () => {
				hasRoomFor = (key) => key.endsWith(":a");
				const a = await openTab("a");
				await a.recover();
				const b = await openTab("b");
				const claimed = await b.claimDrafts(DOC_ID);
				expect(b.takeRecoverableDrafts(DOC_ID, claimed, true).kept).toEqual([]);
				b.releaseKeptDraft(DOC_ID, "old");
				expect(a.loadDraft(DOC_ID)?.markdown).toBe("Old format.");
			});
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
