import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answeringClient, asQueryResult } from "@/lib/live-query/fake-server";
import { dismissIssues } from "@/lib/proofing/dismissed";
import {
	accountSettingsKey,
	forgetAccount,
	rememberOwnDocuments,
	SETTINGS_DIRTY_STORAGE_KEY,
} from "./account-data";
import { isAccountDeleted } from "./account-storage";
import { SETTINGS_STORAGE_KEY } from "./appearance";
import {
	DEFAULTS,
	type StudioSettings,
	serializeSynced,
} from "./settings-schema";
import { SETTINGS_RETRY_BASE_MS } from "./use-settings-sync";

/**
 * The Convex side is mocked rather than mounted: the behaviour under test is
 * the ordering (hydrate, then adopt, then push) and what does NOT get sent, and
 * a real ConvexProvider would only add a socket to that. The mutation and the
 * query results are the contract `convex/settings.test.ts` pins on the server.
 */
type RemoteSettings =
	| Error
	| { json: string; updatedAt: number }
	| null
	| undefined;

const state = {
	isAuthenticated: true,
	userId: "writer-a" as string | null,
	remote: undefined as RemoteSettings,
};

type SaveResult =
	| { saved: true; conflict: false; updatedAt: number; json?: undefined }
	| {
			saved: false;
			conflict: true;
			json: string | null;
			updatedAt: number | null;
	  };

const saveMock = vi.fn(
	async (_args: {
		json: string;
		expectedUpdatedAt?: number;
	}): Promise<SaveResult> => ({ saved: true, conflict: false, updatedAt: 1 }),
);

/** The `json` the mocked mutation was called with, parsed. */
function sentJson(call: number): Record<string, unknown> {
	const args = saveMock.mock.calls[call]?.[0];
	expect(args).toBeDefined();
	return JSON.parse((args as { json: string }).json);
}

vi.mock("convex/react", () => ({
	useConvex: () => answeringClient,
	useConvexAuth: () => ({
		isAuthenticated: state.isAuthenticated,
		isLoading: false,
	}),
	useQuery_experimental: ({ args }: { args: unknown }) =>
		asQueryResult(args === "skip" ? undefined : state.remote),
	useMutation: () => saveMock,
}));

vi.mock("@clerk/nextjs", () => ({
	useAuth: () => ({ userId: state.userId }),
}));

const { useSettingsSync } = await import("./use-settings-sync");

/**
 * happy-dom in this project's vitest config exposes no `window.localStorage`,
 * and the hook's whole device-storage half depends on it, so the tests supply a
 * minimal one rather than skipping that half.
 */
const storageBacking = new Map<string, string>();
const localStorageStub: Storage = {
	getItem: (key) => storageBacking.get(key) ?? null,
	setItem: (key, value) => {
		storageBacking.set(key, String(value));
	},
	removeItem: (key) => {
		storageBacking.delete(key);
	},
	clear: () => storageBacking.clear(),
	key: (index) => [...storageBacking.keys()][index] ?? null,
	get length() {
		return storageBacking.size;
	},
};

let container: HTMLDivElement;
let root: Root;
let latest: StudioSettings = DEFAULTS;
let setSettingsExternally: ((next: StudioSettings) => void) | null = null;

function Harness({ initial }: { initial: StudioSettings }) {
	const [settings, setSettings] = useState(initial);
	useSettingsSync(settings, setSettings);
	latest = settings;
	setSettingsExternally = (next) => setSettings(next);
	return null;
}

function render(initial: StudioSettings) {
	act(() => {
		root.render(createElement(Harness, { initial }));
	});
}

function flushDebounce() {
	act(() => {
		vi.advanceTimersByTime(2000);
	});
}

beforeEach(() => {
	// @ts-expect-error React's act environment flag is not in the DOM typings.
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
	vi.useFakeTimers();
	saveMock.mockClear();
	state.isAuthenticated = true;
	state.userId = "writer-a";
	state.remote = undefined;
	Object.defineProperty(window, "localStorage", {
		value: localStorageStub,
		configurable: true,
	});
	storageBacking.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	vi.useRealTimers();
});

describe("useSettingsSync", () => {
	it("writes every setting to localStorage, device-local ones included", () => {
		state.isAuthenticated = false;
		render({ ...DEFAULTS, appearance: "dark", theme: "aurora" });

		const stored = JSON.parse(
			window.localStorage.getItem(SETTINGS_STORAGE_KEY) as string,
		);
		expect(stored.appearance).toBe("dark");
		expect(stored.theme).toBe("aurora");
	});

	it("does not touch Convex while signed out", () => {
		state.isAuthenticated = false;
		render({ ...DEFAULTS, theme: "dawn" });
		flushDebounce();
		expect(saveMock).not.toHaveBeenCalled();
	});

	it("waits for the query before deciding anything", () => {
		state.remote = undefined;
		render(DEFAULTS);
		flushDebounce();
		expect(saveMock).not.toHaveBeenCalled();
	});

	it("seeds the server from this device when the account has no settings yet", () => {
		state.remote = null;
		render({ ...DEFAULTS, theme: "aurora", appearance: "dark" });
		flushDebounce();

		expect(saveMock).toHaveBeenCalledTimes(1);
		const sent = sentJson(0);
		expect(sent.theme).toBe("aurora");
		// The seed must not carry this screen's preferences onto every other device.
		expect(sent).not.toHaveProperty("appearance");
	});

	it("lets the server win on first hydration, but only over synced keys", () => {
		state.remote = {
			json: JSON.stringify({ theme: "dawn", lint: true }),
			updatedAt: 10,
		};
		render({
			...DEFAULTS,
			theme: "aurora",
			appearance: "dark",
			readingScale: 1.5,
		});

		expect(latest.theme).toBe("dawn");
		expect(latest.lint).toBe(true);
		// Hydrating from another machine must not restyle this one.
		expect(latest.appearance).toBe("dark");
		expect(latest.readingScale).toBe(1.5);
	});

	it("keeps and re-sends a dirty value restored after an offline reload", () => {
		window.localStorage.setItem(
			SETTINGS_DIRTY_STORAGE_KEY,
			JSON.stringify(["theme"]),
		);
		state.remote = {
			json: serializeSynced({ ...DEFAULTS, theme: "dawn" }),
			updatedAt: 10,
		};
		render({ ...DEFAULTS, theme: "moonlit" });

		expect(latest.theme).toBe("moonlit");
		flushDebounce();
		expect(saveMock).toHaveBeenCalledTimes(1);
		expect(sentJson(0).theme).toBe("moonlit");
	});

	it("does not push straight back what it just hydrated", () => {
		state.remote = {
			json: serializeSynced({ ...DEFAULTS, theme: "dawn" }),
			updatedAt: 10,
		};
		render(DEFAULTS);
		flushDebounce();
		expect(saveMock).not.toHaveBeenCalled();
	});

	it("pushes a change to a synced setting", () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 10 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();

		act(() => setSettingsExternally?.({ ...latest, theme: "moonlit" }));
		flushDebounce();

		expect(saveMock).toHaveBeenCalledTimes(1);
		const sent = sentJson(0);
		expect(sent.theme).toBe("moonlit");
	});

	it("costs no mutation when only a device-local setting changes", () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 10 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();

		act(() =>
			setSettingsExternally?.({
				...latest,
				appearance: "light",
				readingScale: 1.2,
				formattingToolbar: false,
				sideTool: "outline",
			}),
		);
		flushDebounce();

		expect(saveMock).not.toHaveBeenCalled();
	});

	it("coalesces a burst of changes into one write", () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 10 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();

		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));
		act(() => setSettingsExternally?.({ ...latest, theme: "dawn" }));
		act(() => setSettingsExternally?.({ ...latest, theme: "moonlit" }));
		flushDebounce();

		expect(saveMock).toHaveBeenCalledTimes(1);
		expect(sentJson(0).theme).toBe("moonlit");
	});

	it("adopts a change made on another device", () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 10 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();

		state.remote = {
			json: serializeSynced({ ...DEFAULTS, readingFont: "serif" }),
			updatedAt: 20,
		};
		// Re-render so the mocked query is read again with the new state.
		render(DEFAULTS);

		expect(latest.readingFont).toBe("serif");
		// Adopting is not a local change; echoing it back would loop.
		flushDebounce();
		expect(saveMock).not.toHaveBeenCalled();
	});

	it("ignores the reactive echo of its own write", () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 10 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();

		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));
		flushDebounce();
		expect(saveMock).toHaveBeenCalledTimes(1);

		// The server now reports exactly what we sent.
		state.remote = {
			json: serializeSynced({ ...DEFAULTS, theme: "aurora" }),
			updatedAt: 30,
		};
		// Re-render so the mocked query is read again with the new state.
		render(DEFAULTS);
		flushDebounce();

		expect(latest.theme).toBe("aurora");
		expect(saveMock).toHaveBeenCalledTimes(1);
	});

	it("compare-and-sets against the stamp it last saw", async () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 42 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();

		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));
		flushDebounce();

		// An unconditional write is how a tab left open overnight reverts another
		// device's settings the moment someone toggles one thing in it.
		expect(saveMock.mock.calls[0]?.[0]?.expectedUpdatedAt).toBe(42);
	});

	it("carries settings this build does not know about straight back", async () => {
		// What a newer native client wrote and this older web build cannot name.
		const stored = JSON.stringify({
			...JSON.parse(serializeSynced(DEFAULTS)),
			futureSetting: { nested: true },
		});
		state.remote = { json: stored, updatedAt: 7 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();

		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));
		flushDebounce();

		const sent = sentJson(0);
		expect(sent.theme).toBe("aurora");
		// Dropping this key would silently reset that setting on every device.
		expect(sent.futureSetting).toEqual({ nested: true });
	});

	it("retries a failed save instead of dropping the change", async () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 1 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();
		saveMock.mockRejectedValueOnce(new Error("offline"));

		act(() => setSettingsExternally?.({ ...latest, theme: "moonlit" }));
		flushDebounce();
		await act(async () => {});
		expect(saveMock).toHaveBeenCalledTimes(1);

		// The backoff timer fires and the same change goes again.
		await act(async () => {
			vi.advanceTimersByTime(SETTINGS_RETRY_BASE_MS + 100);
		});
		await act(async () => {});

		expect(saveMock).toHaveBeenCalledTimes(2);
		expect(sentJson(1).theme).toBe("moonlit");
	});

	it("on a lost compare-and-set, keeps this device's change and adopts the rest", async () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 1 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();

		// Another device changed the reading font while this one changed the
		// theme, and got there first.
		const winner = serializeSynced({
			...DEFAULTS,
			readingFont: "serif",
			theme: "dawn",
		});
		saveMock.mockResolvedValueOnce({
			saved: false,
			conflict: true,
			json: winner,
			updatedAt: 99,
		});

		act(() => setSettingsExternally?.({ ...latest, theme: "moonlit" }));
		flushDebounce();
		await act(async () => {});

		// The setting the writer just changed survives; the one they did not
		// touch takes the other device's value.
		expect(latest.theme).toBe("moonlit");
		expect(latest.readingFont).toBe("serif");
	});

	it("re-sends when the winner changed only the same held key", async () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 1 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();
		saveMock.mockResolvedValueOnce({
			saved: false,
			conflict: true,
			json: serializeSynced({ ...DEFAULTS, theme: "dawn" }),
			updatedAt: 99,
		});

		act(() => setSettingsExternally?.({ ...latest, theme: "moonlit" }));
		flushDebounce();
		await act(async () => {});
		flushDebounce();
		await act(async () => {});

		expect(saveMock.mock.calls.length).toBeGreaterThanOrEqual(2);
		const retry = saveMock.mock.calls.at(-1)?.[0];
		expect(retry?.expectedUpdatedAt).toBe(99);
		expect(JSON.parse(retry?.json as string).theme).toBe("moonlit");
	});

	it("keeps the local change when the save fails, so nothing is silently lost", async () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 10 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();
		saveMock.mockRejectedValueOnce(new Error("offline"));

		act(() => setSettingsExternally?.({ ...latest, theme: "moonlit" }));
		flushDebounce();
		await act(async () => {});

		expect(latest.theme).toBe("moonlit");
		expect(
			JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) as string)
				.theme,
		).toBe("moonlit");
	});
});

describe("a second account on the same browser", () => {
	const mine: StudioSettings = {
		...DEFAULTS,
		theme: "aurora",
		dictionary: ["Valkyrie"],
		checksOff: ["PassiveVoice"],
	};
	const theirs = { ...DEFAULTS, dictionary: ["Odin"] };
	const keep = (userId: string, settings: StudioSettings, unsent: string[]) =>
		storageBacking.set(
			accountSettingsKey(userId),
			JSON.stringify({ json: serializeSynced(settings), unsent }),
		);
	const itemsWith = (word: string) =>
		[...storageBacking].flatMap(([key, value]) =>
			value.includes(word) ? [key] : [],
		);
	const stubReload = () =>
		vi.spyOn(window.location, "reload").mockImplementation(() => {});

	it("stores a writer's words only under that writer's own key", () => {
		state.remote = { json: serializeSynced(mine), updatedAt: 5 };
		render(DEFAULTS);
		flushDebounce();

		expect(itemsWith("Valkyrie")).toEqual([accountSettingsKey("writer-a")]);
		expect(itemsWith("PassiveVoice")).toEqual([accountSettingsKey("writer-a")]);
	});

	it.each([
		["a new account", null, []],
		[
			"an account whose settings have no dictionary yet",
			{ json: JSON.stringify({ theme: "dawn" }), updatedAt: 5 },
			[],
		],
		[
			"an account with its own words",
			{ json: serializeSynced(theirs), updatedAt: 5 },
			["Odin"],
		],
	])("gives and sends none of them to %s", (_who, remote, words) => {
		keep("writer-b", mine, ["dictionary"]);
		const left = storageBacking.get(accountSettingsKey("writer-b"));
		state.remote = remote;
		render(mine);
		flushDebounce();

		expect(latest).toMatchObject({ dictionary: words, checksOff: [] });
		for (const [{ json }] of saveMock.mock.calls)
			expect(json).not.toContain("Valkyrie");
		expect(storageBacking.get(accountSettingsKey("writer-b"))).toBe(left);
	});

	it("keeps the words and unsent changes of a writer who signs in again", () => {
		keep("writer-a", mine, ["dictionary"]);
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 5 };
		render(DEFAULTS);
		flushDebounce();

		expect(latest.dictionary).toEqual(["Valkyrie"]);
		expect(sentJson(0).dictionary).toEqual(["Valkyrie"]);
	});

	it("does not send one writer's unsent theme for another", () => {
		keep("writer-b", mine, ["theme"]);
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 5 };
		render(DEFAULTS);
		flushDebounce();

		expect(latest.theme).toBe(DEFAULTS.theme);
		expect(saveMock).not.toHaveBeenCalled();
	});

	const hearOtherTab = (settings: StudioSettings, unsent: string[]) => {
		keep("writer-a", settings, unsent);
		act(() => {
			window.dispatchEvent(
				new StorageEvent("storage", { key: accountSettingsKey("writer-a") }),
			);
		});
	};
	const kept = () => {
		const { json, unsent } = JSON.parse(
			storageBacking.get(accountSettingsKey("writer-a")) ?? "{}",
		);
		return { ...JSON.parse(json), unsent };
	};

	it.each([
		["before the server answered", undefined],
		[
			"after the server answered",
			{ json: JSON.stringify({ theme: DEFAULTS.theme }), updatedAt: 5 },
		],
	])("keeps the unsent word of another tab, %s", (_when, remote) => {
		keep("writer-a", DEFAULTS, ["theme"]);
		state.remote = remote;
		render(DEFAULTS);
		hearOtherTab({ ...DEFAULTS, dictionary: ["Valkyrie"] }, ["dictionary"]);
		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));

		expect(kept()).toMatchObject({
			theme: "aurora",
			dictionary: ["Valkyrie"],
			unsent: ["theme", "dictionary"],
		});
	});

	it("lets go of the other tab's change when that tab has sent it", () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 5 };
		render(DEFAULTS);
		hearOtherTab({ ...DEFAULTS, dictionary: ["Valkyrie"] }, ["dictionary"]);
		hearOtherTab({ ...DEFAULTS, dictionary: ["Valkyrie"] }, []);
		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));

		expect(kept()).toMatchObject({ theme: "aurora", unsent: ["theme"] });
	});

	it("does not bring back another tab's word that was deleted since", () => {
		const words = { ...DEFAULTS, dictionary: ["Valkyrie"] };
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 5 };
		render(DEFAULTS);
		hearOtherTab(words, ["dictionary"]);
		state.remote = { json: serializeSynced(words), updatedAt: 6 };
		render(DEFAULTS);
		expect(kept()).toMatchObject({ dictionary: ["Valkyrie"], unsent: [] });
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 7 };
		render(DEFAULTS);
		expect(kept()).toMatchObject({ dictionary: [], unsent: [] });
	});

	it("writes its own unsent change again after another tab wrote over it", () => {
		state.remote = undefined;
		render(DEFAULTS);
		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 5 };
		render(DEFAULTS);
		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));
		expect(kept()).toMatchObject({ theme: "aurora", unsent: ["theme"] });
		hearOtherTab({ ...DEFAULTS, theme: "twilight" }, []);
		act(() => setSettingsExternally?.({ ...latest, appearance: "dark" }));
		expect(kept()).toMatchObject({ theme: "aurora", unsent: ["theme"] });
	});

	it("forgets another tab's change when the storage was cleared", () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 5 };
		render(DEFAULTS);
		hearOtherTab({ ...DEFAULTS, dictionary: ["Valkyrie"] }, ["dictionary"]);
		storageBacking.clear();
		act(() => {
			window.dispatchEvent(new StorageEvent("storage", { key: null }));
		});
		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));
		expect(kept()).toMatchObject({
			theme: "aurora",
			dictionary: [],
			unsent: ["theme"],
		});
	});

	it("keeps this tab's own value when both tabs changed the same setting", () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 5 };
		render(DEFAULTS);
		hearOtherTab({ ...DEFAULTS, theme: "dawn" }, ["theme"]);
		act(() => setSettingsExternally?.({ ...latest, theme: "aurora" }));
		hearOtherTab({ ...DEFAULTS, theme: "dawn" }, ["theme"]);
		act(() => setSettingsExternally?.({ ...latest, dictionary: ["Odin"] }));

		expect(kept()).toMatchObject({ theme: "aurora", dictionary: ["Odin"] });
		expect(kept().unsent.toSorted()).toEqual(["dictionary", "theme"]);
	});

	it("ignores words left in the settings that all accounts share", () => {
		storageBacking.set(
			SETTINGS_DIRTY_STORAGE_KEY,
			JSON.stringify(["dictionary"]),
		);
		state.remote = null;
		render(mine);
		flushDebounce();

		expect(latest.dictionary).toEqual([]);
		expect(sentJson(0).dictionary).toEqual([]);
		expect(itemsWith("Valkyrie")).toEqual([]);
	});

	it("reloads and sends nothing when the account changes in an open tab", () => {
		const reload = stubReload();
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 5 };
		render(DEFAULTS);
		act(() => setSettingsExternally?.(mine));
		const before = storageBacking.get(accountSettingsKey("writer-a"));
		state.userId = "writer-b";
		state.remote = { json: serializeSynced(theirs), updatedAt: 6 };
		render(DEFAULTS);
		act(() => {
			window.dispatchEvent(new Event("beforeunload"));
			window.dispatchEvent(new Event("online"));
		});
		flushDebounce();

		expect(reload).toHaveBeenCalled();
		expect(saveMock).not.toHaveBeenCalled();
		expect(itemsWith("Valkyrie")).toEqual([accountSettingsKey("writer-a")]);
		expect(storageBacking.get(accountSettingsKey("writer-a"))).toBe(before);
		reload.mockRestore();
	});

	it.each([
		["are still loading", undefined],
		["did not load", new Error("Function execution timed out")],
	])("sends nothing on any path while the stored ones %s, then sends the change on top of them", async (_, remote) => {
		state.remote = remote;
		storageBacking.set(
			accountSettingsKey("writer-a"),
			JSON.stringify({
				json: JSON.stringify({ readingFont: "serif" }),
				unsent: ["readingFont"],
			}),
		);
		render(DEFAULTS);
		const hidden = vi
			.spyOn(document, "visibilityState", "get")
			.mockReturnValue("hidden");
		act(() => {
			for (const event of ["online", "visibilitychange", "beforeunload"]) {
				window.dispatchEvent(new Event(event));
			}
		});
		hidden.mockRestore();
		flushDebounce();
		act(() => root.unmount());
		expect(saveMock).not.toHaveBeenCalled();

		root = createRoot(container);
		const theirs = JSON.stringify({ newerSetting: "kept" });
		state.remote = { json: theirs, updatedAt: 5 };
		render(DEFAULTS);
		flushDebounce();
		expect(saveMock.mock.calls[0]?.[0].expectedUpdatedAt).toBe(5);
		expect(sentJson(0)).toMatchObject({
			readingFont: "serif",
			newerSetting: "kept",
		});
	});

	it("saves again after the browser's storage was cleared", () => {
		state.remote = { json: serializeSynced(DEFAULTS), updatedAt: 5 };
		render(DEFAULTS);
		storageBacking.clear();
		act(() => setSettingsExternally?.(mine));
		flushDebounce();

		expect(sentJson(0).dictionary).toEqual(["Valkyrie"]);
		expect(itemsWith("Valkyrie")).toEqual([accountSettingsKey("writer-a")]);
	});

	it("leaves nothing behind when the account is deleted, and keeps the other's", () => {
		state.userId = "writer-c";
		keep("writer-b", theirs, []);
		dismissIssues("writer-b:document", ["issue"]);
		for (const key of ["draft:theirs:tab", "overflow:theirs:closed"]) {
			storageBacking.set(`recto:${key}`, "their unsent words");
		}
		const others = [...storageBacking.keys()];
		state.remote = { json: serializeSynced(mine), updatedAt: 5 };
		render(mine);
		dismissIssues("writer-c:document", ["issue"]);
		for (const key of [
			"draft:mine-1",
			"draft:mine-1:tab",
			"legacy-draft:mine-1",
			"overflow:mine-2:closed",
		]) {
			storageBacking.set(`recto:${key}`, "my unsent words");
		}
		rememberOwnDocuments("writer-c", ["mine-1", "mine-2"]);
		rememberOwnDocuments("writer-c", []);
		forgetAccount("writer-c");

		expect([...storageBacking.keys()]).toEqual(others);
	});
});

describe("a deleted account", () => {
	const words = (theme: StudioSettings["theme"] = DEFAULTS.theme) => ({
		...DEFAULTS,
		theme,
		dictionary: ["Valkyrie"],
	});
	const signIn = (userId: string) => {
		state.userId = userId;
		state.remote = { json: serializeSynced(words()), updatedAt: 5 };
		render(DEFAULTS);
		flushDebounce();
		saveMock.mockClear();
	};
	const answerLater = () => {
		let answer: (result: SaveResult) => void = () => {};
		saveMock.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		return (result: SaveResult) => act(async () => answer(result));
	};

	it.each<[string, SaveResult]>([
		["accepted", { saved: true, conflict: false, updatedAt: 6 }],
		[
			"refused for a newer copy",
			{
				saved: false,
				conflict: true,
				json: serializeSynced(words("dawn")),
				updatedAt: 6,
			},
		],
	])("stays gone when an open save is %s", async (how, result) => {
		const userId = `deleted-${how}`;
		signIn(userId);
		const answer = answerLater();
		act(() => setSettingsExternally?.(words("aurora")));
		flushDebounce();
		expect(saveMock).toHaveBeenCalledTimes(1);

		forgetAccount(userId);
		await answer(result);
		flushDebounce();
		expect([...storageBacking]).toEqual([]);
		expect(saveMock).toHaveBeenCalledTimes(1);
	});

	it("stays gone when a change was taken back just before", () => {
		signIn("deleted-reverted");
		act(() => setSettingsExternally?.(words("aurora")));
		act(() => setSettingsExternally?.(words()));
		forgetAccount("deleted-reverted");
		act(() => {
			window.dispatchEvent(new Event("beforeunload"));
		});
		expect([...storageBacking]).toEqual([]);
	});

	it("stays gone when it was deleted in another tab", async () => {
		const userId = "deleted-elsewhere";
		const list = `${userId}:document`;
		signIn(userId);
		dismissIssues(list, ["one"]);
		vi.useRealTimers();
		vi.resetModules();
		const otherTab = await import("./account-data");
		otherTab.forgetAccount(userId);
		await vi.waitFor(() => expect(isAccountDeleted(userId)).toBe(true));

		act(() => setSettingsExternally?.(words("aurora")));
		dismissIssues(list, ["two"]);
		expect([...storageBacking]).toEqual([]);
	});
});

describe("settings adopted from the server", () => {
	const holding = (...dictionary: string[]) => ({
		json: serializeSynced({ ...DEFAULTS, dictionary }),
		updatedAt: dictionary.length,
	});
	const unsent = () =>
		JSON.parse(storageBacking.get(accountSettingsKey("writer-a")) ?? "{}")
			.unsent;

	it.each([
		["this device already has them", true],
		["they come from another tab", false],
	])("are not this device's own changes when %s", (_when, isStored) => {
		if (isStored)
			storageBacking.set(
				accountSettingsKey("writer-a"),
				JSON.stringify({ json: holding("Odin").json, unsent: [] }),
			);
		state.remote = holding("Odin");
		render(DEFAULTS);
		expect(unsent()).toEqual([]);

		state.remote = holding("Odin", "Freya");
		render(DEFAULTS);
		act(() => vi.advanceTimersByTime(300));
		state.remote = holding("Odin", "Freya", "Thor");
		render(DEFAULTS);
		flushDebounce();
		expect(latest.dictionary).toEqual(["Odin", "Freya", "Thor"]);
		expect(saveMock).not.toHaveBeenCalled();
	});

	it("still sends a change that is taken back while its save is open", async () => {
		state.remote = holding("Odin");
		render(DEFAULTS);
		let answer: (result: SaveResult) => void = () => {};
		saveMock.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		const start = latest;
		act(() => setSettingsExternally?.({ ...start, theme: "aurora" }));
		flushDebounce();
		act(() => setSettingsExternally?.(start));
		await act(async () =>
			answer({ saved: true, conflict: false, updatedAt: 9 }),
		);
		flushDebounce();
		expect(sentJson(1).theme).toBe(start.theme);
	});
});
