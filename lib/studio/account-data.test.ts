import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetAccount, rememberOwnDocuments } from "./account-data";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("forgetAccount", () => {
	it("removes the account's drafts even when the device has no storage left", () => {
		const stored = new Map([
			["recto:draft:mine:tab", "text"],
			["recto:draft:theirs:tab", "text"],
		]);
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.stubGlobal("localStorage", {
			get length() {
				return stored.size;
			},
			key: (index: number) => [...stored.keys()][index] ?? null,
			getItem: (key: string) => stored.get(key) ?? null,
			setItem: () => {
				throw new DOMException("full", "QuotaExceededError");
			},
			removeItem: (key: string) => stored.delete(key),
		});

		rememberOwnDocuments("writer", ["mine"]);
		forgetAccount("writer");

		expect([...stored.keys()]).toEqual(["recto:draft:theirs:tab"]);
	});
});
