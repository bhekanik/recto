import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CheckSurface } from "@/lib/editor/checks";
import { EDITOR_CHANGE_EVENT } from "@/lib/events";
import { DEFAULTS } from "@/lib/studio/settings-schema";
import { applyFixes, publishCheck, useActiveCheck } from "./active-check";
import * as client from "./client";
import type { CheckResult, Issue } from "./types";
import { useWritingCheck } from "./use-writing-check";

const ISSUE: Issue = {
	id: "teh",
	key: "teh",
	rule: "SpellCheck",
	category: "spelling",
	message: "",
	text: "teh",
	from: 4,
	to: 7,
	fixes: [{ from: 4, to: 7, text: "the" }],
};
const FOUND: CheckResult = { issues: [ISSUE], stats: null, engine: "ready" };

function surface() {
	const show = vi.fn(() => true);
	const replace = vi.fn(() => true);
	const checks: CheckSurface = {
		read: () => ({ markdown: "One teh here.", show }),
		clear: vi.fn(),
		replace,
		reveal: () => true,
		rangeIn: () => null,
		rect: () => null,
		element: () => null,
		next: () => null,
	};
	return { checks, show, replace };
}

const SETTINGS = { ...DEFAULTS, spellcheck: true };
let answers: ((result: CheckResult, final: boolean) => void)[];
let root: Root;
let rich: ReturnType<typeof surface>;
let code: ReturnType<typeof surface>;
let active: ReturnType<typeof useActiveCheck>;

function Pane({
	mode,
	isActive,
	documentLang,
}: {
	mode: "rich" | "raw";
	isActive: boolean;
	documentLang?: string;
}) {
	useWritingCheck({
		userId: "writer",
		documentId: "doc",
		documentLang,
		settings: SETTINGS,
		isActive,
		isEditing: true,
		editor: mode === "rich" ? "rich" : "code",
		getSurface: () => (mode === "rich" ? rich : code).checks,
		getAllSurfaces: () => [rich.checks, code.checks],
		beforeFix: () => {},
		signal: mode,
	});
	active = useActiveCheck();
	return null;
}

const show = (mode: "rich" | "raw", isActive = true, documentLang?: string) =>
	act(() => root.render(createElement(Pane, { mode, isActive, documentLang })));
const pause = () => act(() => vi.advanceTimersByTimeAsync(450));

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	vi.useFakeTimers();
	answers = [];
	vi.spyOn(client, "holdChecker").mockReturnValue(() => {});
	vi.spyOn(client, "requestCheck").mockImplementation((_text, _options, done) =>
		answers.push(done),
	);
	rich = surface();
	code = surface();
	root = createRoot(document.createElement("div"));
});

afterEach(() => {
	act(() => root.unmount());
	publishCheck(null);
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it("never corrects the editor that a mode switch hid", async () => {
	show("rich");
	await pause();
	act(() => answers[0]?.(FOUND, true));
	expect(active.check?.issues).toHaveLength(1);

	show("raw");
	expect(active.check?.issues).toEqual([]);
	expect(active.check?.surface).toBe(code.checks);
	const fix = ISSUE.fixes[0];
	if (fix) act(() => void applyFixes([{ issue: ISSUE, fix }]));
	expect(rich.replace).not.toHaveBeenCalled();
});

it("drops a result for the hidden editor and checks the visible one", async () => {
	show("rich");
	await pause();
	show("raw");
	act(() => answers[0]?.(FOUND, true));
	expect(rich.show).not.toHaveBeenCalled();

	await pause();
	act(() => answers[1]?.(FOUND, true));
	expect(code.show).toHaveBeenCalledWith([ISSUE]);
	expect(active.check?.issues).toHaveLength(1);
});

it("checks again when another pane edits the document, and on focus", async () => {
	show("raw", false);
	await pause();
	act(() => answers[0]?.(FOUND, true));
	window.dispatchEvent(
		new CustomEvent(EDITOR_CHANGE_EVENT, { detail: { documentId: "other" } }),
	);
	await pause();
	expect(answers).toHaveLength(1);

	window.dispatchEvent(
		new CustomEvent(EDITOR_CHANGE_EVENT, { detail: { documentId: "doc" } }),
	);
	await pause();
	expect(answers).toHaveLength(2);

	act(() => answers[1]?.(FOUND, true));
	show("raw", true);
	await pause();
	expect(answers).toHaveLength(3);
});

it("offers no correction that the editor would refuse", async () => {
	rich.checks.read = () => ({
		markdown: "One teh here.",
		show: rich.show,
		canApply: (_issue, fix) => fix.text !== "the",
	});
	const other = { from: 4, to: 7, text: "ten" };
	show("rich");
	await pause();
	act(() =>
		answers[0]?.(
			{ ...FOUND, issues: [{ ...ISSUE, fixes: [...ISSUE.fixes, other] }] },
			true,
		),
	);
	expect(active.check?.issues[0]?.fixes).toEqual([other]);
	expect(rich.show).toHaveBeenCalledWith(active.check?.issues);
});

it("forwards isOtherLanguage to requestCheck for non-English frontmatter in Rich and Raw modes", async () => {
	const seen: { markdown: string; isOtherLanguage?: boolean }[] = [];
	vi.spyOn(client, "requestCheck").mockImplementation(
		(markdown, options, done) => {
			seen.push({ markdown, isOtherLanguage: options.isOtherLanguage });
			done({ issues: [], stats: null, engine: "not-english" }, true);
		},
	);
	rich.checks.read = () => ({
		markdown: "Bonjour tout le monde, comment allez-vous.\n",
		show: rich.show,
	});
	code.checks.read = () => ({
		markdown:
			"---\ntitle: Notes\nlang: fr\n---\n\nBonjour tout le monde, comment allez-vous.\n",
		show: code.show,
	});

	show("rich", true, "fr");
	await pause();
	show("raw", true, "fr");
	await pause();

	expect(seen).toHaveLength(2);
	expect(seen[0]?.isOtherLanguage).toBe(true);
	expect(seen[1]?.isOtherLanguage).toBe(true);
	expect(active.check?.engine).toBe("not-english");
	expect(active.check?.issues).toEqual([]);
});
