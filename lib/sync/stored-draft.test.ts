import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryStorage } from "./memory-storage";

const loaded: string[] = [];

vi.mock("@/lib/markdown", () => {
	loaded.push("lib/markdown");
	return {};
});
vi.mock("js-yaml", () => {
	loaded.push("js-yaml");
	return {};
});

describe("the error pages", () => {
	it("load without the markdown and YAML libraries", async () => {
		await import("@/app/error");
		await import("@/app/global-error");

		expect(loaded).toEqual([]);
	});
});

describe("whether this tab has a draft to promise back", () => {
	const draft = JSON.stringify({ markdown: "Words.", updatedAt: 1 });

	async function hasDraft(items: Record<string, string>) {
		for (const [key, value] of Object.entries(items))
			localStorage.setItem(key, value);
		const { hasDraftInThisTab } = await import("./stored-draft");
		return hasDraftInThisTab();
	}

	beforeEach(() => {
		vi.resetModules();
		vi.stubGlobal("localStorage", createMemoryStorage());
		window.sessionStorage.setItem("recto:tab-id", "mine");
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		window.sessionStorage.clear();
	});

	it("has one when this tab's draft can be read", async () => {
		expect(await hasDraft({ "recto:draft:doc1:mine": draft })).toBe(true);
	});

	it("does not count drafts of other tabs or drafts set aside", async () => {
		expect(
			await hasDraft({
				"recto:draft:doc1:other": draft,
				"recto:draft:doc1:kept-1": draft,
				"recto:draft:doc1": draft,
			}),
		).toBe(false);
	});

	it.each([
		"",
		"{",
		"null",
		"{}",
		'{"markdown":1}',
	])("does not count a draft it cannot read: %j", async (value) => {
		expect(await hasDraft({ "recto:draft:doc1:mine": value })).toBe(false);
	});

	it("has none when the browser refuses storage", async () => {
		const refuse = () => {
			throw new DOMException("Storage is off", "SecurityError");
		};
		vi.stubGlobal("localStorage", { getItem: refuse, key: refuse });
		vi.stubGlobal("sessionStorage", { getItem: refuse, setItem: refuse });

		expect(await hasDraft({})).toBe(false);
	});
});
