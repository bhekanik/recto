import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CheckSurface } from "@/lib/editor/checks";
import { pickCheck } from "@/lib/editor/checks";
import { openNextIssue, publishCheck } from "@/lib/proofing/active-check";
import type { DraftStats, Issue } from "@/lib/proofing/types";
import { StudioSettingsProvider } from "@/lib/studio/settings-context";
import { DEFAULTS } from "@/lib/studio/settings-schema";
import type { StudioSettingsApi } from "@/lib/studio/use-studio-settings";
import { CheckPanel } from "./check-panel";
import { IssueCard } from "./issue-card";

const issue = (text: string, part: Partial<Issue> = {}): Issue => ({
	id: text,
	key: `key-${text}`,
	rule: "SpellCheck",
	category: "spelling",
	message: `“${text}” is not in the dictionary.`,
	text,
	from: 0,
	to: text.length,
	fixes: [{ from: 0, to: text.length, text: "the" }],
	...part,
});

const FIRST = issue("teh");
const SECOND = issue("could of", {
	rule: "ModalOf",
	category: "grammar",
	message: "Use have.",
});

let root: Root;
let surface: CheckSurface;
const addToDictionary = vi.fn();
const setCheckOff = vi.fn();

const button = (name: string) =>
	[...document.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
const press = (name: string) =>
	act(async () => {
		const target = button(name);
		if (!target) throw new Error(`No button called ${name}`);
		target.click();
	});
const STATS: DraftStats = {
	characters: 20,
	letters: 16,
	words: 4,
	sentences: 1,
	paragraphs: 1,
	hard: 0,
	veryHard: 0,
	grade: 5,
};
const publish = (issues: Issue[], stats: DraftStats | null = STATS) =>
	publishCheck({
		documentId: "doc",
		issues,
		stats,
		engine: "ready",
		surface,
		beforeFix: () => {},
	});

beforeEach(async () => {
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
	const stored = new Map<string, string>();
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => stored.get(key) ?? null,
			setItem: (key: string, value: string) => stored.set(key, value),
			removeItem: (key: string) => stored.delete(key),
		},
	});
	vi.clearAllMocks();
	surface = {
		read: () => null,
		clear: () => {},
		replace: vi.fn(() => true),
		reveal: vi.fn(() => true),
		rect: () => new DOMRect(10, 10, 20, 10),
		element: () => null,
		next: (after) => (after ? SECOND.id : FIRST.id),
	};
	const settings = {
		...DEFAULTS,
		spellcheck: true,
		addToDictionary,
		setCheckOff,
	} as unknown as StudioSettingsApi;
	const container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	await act(async () => {
		publish([FIRST, SECOND]);
		root.render(
			<StudioSettingsProvider value={settings}>
				<IssueCard />
				<CheckPanel documentId="doc" isPreview={false} onGoTo={(go) => go()} />
			</StudioSettingsProvider>,
		);
	});
});

afterEach(async () => {
	await act(async () => {
		publishCheck(null);
		root.unmount();
	});
	document.body.innerHTML = "";
});

const card = () => document.querySelector("[data-slot=popover-content]");

describe("the correction card", () => {
	it("opens on the word that was clicked and applies its fix", async () => {
		await act(async () => pickCheck(FIRST.id, "click"));
		expect(card()?.textContent).toContain("“teh” is not in the dictionary.");
		await act(async () => {
			card()?.querySelector("button")?.click();
		});
		expect(surface.replace).toHaveBeenCalledWith(FIRST, FIRST.fixes[0]);
		expect(card()).toBeNull();
	});

	it("moves on to the next issue when it was opened from the keyboard", async () => {
		await act(async () => {
			openNextIssue();
		});
		surface.next = () => SECOND.id;
		await act(async () => {
			card()?.querySelector("button")?.click();
		});
		expect(card()?.textContent).toContain("Use have.");
	});

	it("explains itself when the words changed before the fix", async () => {
		vi.mocked(surface.replace).mockReturnValue(false);
		const said: string[] = [];
		const listen = (event: Event) =>
			said.push((event as CustomEvent<{ message: string }>).detail.message);
		window.addEventListener("recto:toast", listen);
		await act(async () => pickCheck(FIRST.id, "click"));
		await act(async () => {
			card()?.querySelector("button")?.click();
		});
		window.removeEventListener("recto:toast", listen);
		expect(said).toEqual(["Those words changed, so nothing was replaced."]);
	});

	it("adds an unknown word to the dictionary", async () => {
		await act(async () => pickCheck(FIRST.id, "click"));
		await press("Add to dictionary");
		expect(addToDictionary).toHaveBeenCalledWith("teh");
	});

	it("turns off a grammar check, and never offers that for spelling", async () => {
		await act(async () => pickCheck(FIRST.id, "click"));
		expect(button("Turn off this check")).toBeUndefined();
		await act(async () => pickCheck(SECOND.id, "click"));
		await press("Turn off this check");
		expect(setCheckOff).toHaveBeenCalledWith("ModalOf", true);
	});
});

describe("the writing check panel", () => {
	it("says so when the check failed, not that nothing is wrong", async () => {
		await act(async () => publish([], null));
		expect(document.body.textContent).toContain("The writing check failed.");
		expect(document.body.textContent).not.toContain("Nothing to fix.");
	});

	it("remembers a dismissed suggestion and can bring it back", async () => {
		await press("Dismiss");
		expect(window.localStorage.getItem("recto:dismissed-checks:doc")).toContain(
			FIRST.key,
		);
		await press("Restore 1 dismissed");
		expect(
			window.localStorage.getItem("recto:dismissed-checks:doc"),
		).toBeNull();
	});

	it("shows one kind of suggestion at a time when filtered", async () => {
		const filter = [...document.querySelectorAll("button")].find((candidate) =>
			candidate.textContent?.startsWith("Grammar"),
		);
		await act(async () => filter?.click());
		const list =
			document.querySelector("[aria-label=Suggestions] ul")?.textContent ?? "";
		expect(list).toContain("could of");
		expect(list).not.toContain("teh");
	});
});
