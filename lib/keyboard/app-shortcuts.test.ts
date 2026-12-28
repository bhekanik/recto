import { describe, expect, it } from "vitest";
import type { Mode } from "@/lib/modes/types";
import {
	type AppShortcutAction,
	createAppShortcutHandler,
	isAddFlagKey,
	isAiAlternativesKey,
	isAlternativesKey,
	isFindKey,
	isGhostKey,
	isSpellcheckKey,
	isStashKey,
	isToggleNotesKey,
	shouldInterceptFind,
	writingCheckChord,
} from "./app-shortcuts";

function findEvent(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
	return {
		key: "f",
		metaKey: true,
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
		...overrides,
	} as KeyboardEvent;
}

describe("isFindKey", () => {
	it("matches ⌘F", () => {
		expect(isFindKey(findEvent({ metaKey: true }))).toBe(true);
	});
	it("matches Ctrl+F", () => {
		expect(isFindKey(findEvent({ metaKey: false, ctrlKey: true }))).toBe(true);
	});
	it("ignores ⌘⇧F (reserved for focus toggle)", () => {
		expect(isFindKey(findEvent({ shiftKey: true }))).toBe(false);
	});
	it("ignores bare F", () => {
		expect(isFindKey(findEvent({ metaKey: false, ctrlKey: false }))).toBe(
			false,
		);
	});
});

describe("shouldInterceptFind", () => {
	const editable: Mode[] = ["rich", "raw", "vim"];
	for (const mode of editable) {
		it(`intercepts in editable lens: ${mode}`, () => {
			expect(shouldInterceptFind(findEvent(), mode)).toBe(true);
		});
	}

	it("does NOT intercept in preview (native browser find falls through)", () => {
		expect(shouldInterceptFind(findEvent(), "preview")).toBe(false);
	});

	it("non-find keys never intercept, even in editable lenses", () => {
		expect(shouldInterceptFind(findEvent({ key: "g" }), "rich")).toBe(false);
	});
});

describe("focus blur chord", () => {
	it("Ctrl+Shift+B toggles focus blur, as ⌃⇧B does in the Mac app", () => {
		const actions: AppShortcutAction[] = [];
		const handle = createAppShortcutHandler((action) => actions.push(action));
		const event = new KeyboardEvent("keydown", {
			key: "B",
			ctrlKey: true,
			shiftKey: true,
			cancelable: true,
		});
		handle(event);
		expect(actions).toEqual([{ type: "toggle-focus-blur" }]);
		expect(event.defaultPrevented).toBe(true);
	});
});

describe("spellcheck chord", () => {
	const semicolon = (init: KeyboardEventInit) =>
		new KeyboardEvent("keydown", { key: ";", cancelable: true, ...init });

	it("⌘; on a Mac, Ctrl+; elsewhere", () => {
		expect(isSpellcheckKey(semicolon({ metaKey: true }), true)).toBe(true);
		expect(isSpellcheckKey(semicolon({ ctrlKey: true }), true)).toBe(false);
		expect(isSpellcheckKey(semicolon({ ctrlKey: true }), false)).toBe(true);
		expect(isSpellcheckKey(semicolon({ metaKey: true }), false)).toBe(false);
	});

	it("leaves ⌘: and plain ; alone", () => {
		expect(
			isSpellcheckKey(semicolon({ metaKey: true, shiftKey: true }), true),
		).toBe(false);
		expect(isSpellcheckKey(semicolon({}), true)).toBe(false);
	});

	it("toggles spellcheck from the app handler", () => {
		const actions: AppShortcutAction[] = [];
		const handle = createAppShortcutHandler((action) => actions.push(action));
		const event = semicolon({ ctrlKey: true });
		handle(event);
		expect(actions).toEqual([{ type: "toggle-spellcheck" }]);
		expect(event.defaultPrevented).toBe(true);
	});
});

describe("writing check chords", () => {
	const semicolon = (init: KeyboardEventInit) =>
		new KeyboardEvent("keydown", {
			key: ";",
			code: "Semicolon",
			cancelable: true,
			...init,
		});

	it("⌘⇧; opens the check and ⌘⌥; goes to the next issue", () => {
		const on = (init: KeyboardEventInit, mac: boolean) =>
			writingCheckChord(semicolon(init), mac);
		expect(on({ key: ":", metaKey: true, shiftKey: true }, true)).toBe(
			"writing-check",
		);
		expect(on({ key: "…", metaKey: true, altKey: true }, true)).toBe(
			"next-issue",
		);
		expect(on({ ctrlKey: true, altKey: true }, false)).toBe("next-issue");
	});

	it("leaves ⌘; and plain typing alone", () => {
		expect(writingCheckChord(semicolon({ metaKey: true }), true)).toBeNull();
		expect(writingCheckChord(semicolon({ shiftKey: true }), true)).toBeNull();
	});
});

describe("flag chords", () => {
	const key = (k: string, init: KeyboardEventInit) =>
		new KeyboardEvent("keydown", { key: k, cancelable: true, ...init });

	it("⌘⇧X flags on a Mac, Ctrl+Shift+X elsewhere; ⌘X stays cut", () => {
		expect(
			isAddFlagKey(key("X", { metaKey: true, shiftKey: true }), true),
		).toBe(true);
		expect(isAddFlagKey(key("x", { metaKey: true }), true)).toBe(false);
		expect(
			isAddFlagKey(key("X", { ctrlKey: true, shiftKey: true }), false),
		).toBe(true);
		expect(
			isAddFlagKey(key("X", { ctrlKey: true, shiftKey: true }), true),
		).toBe(false);
	});

	it("⌃⇧N opens notes on a Mac, Alt+Shift+N elsewhere", () => {
		expect(
			isToggleNotesKey(key("N", { ctrlKey: true, shiftKey: true }), true),
		).toBe(true);
		expect(
			isToggleNotesKey(key("N", { altKey: true, shiftKey: true }), false),
		).toBe(true);
		expect(
			isToggleNotesKey(key("N", { ctrlKey: true, shiftKey: true }), false),
		).toBe(false);
		expect(
			isToggleNotesKey(key("N", { metaKey: true, shiftKey: true }), true),
		).toBe(false);
	});

	it("route through the app handler", () => {
		const actions: AppShortcutAction[] = [];
		const handle = createAppShortcutHandler((action) => actions.push(action));
		handle(key("X", { ctrlKey: true, shiftKey: true }));
		handle(key("N", { altKey: true, shiftKey: true }));
		expect(actions).toEqual([{ type: "add-flag" }, { type: "toggle-notes" }]);
	});
	it("stashes with Control-Shift-X on a Mac and Alt+Shift+X elsewhere, never over Flag this spot", () => {
		expect(isStashKey(key("X", { ctrlKey: true, shiftKey: true }), true)).toBe(
			true,
		);
		expect(isStashKey(key("X", { altKey: true, shiftKey: true }), false)).toBe(
			true,
		);
		expect(isStashKey(key("X", { ctrlKey: true, shiftKey: true }), false)).toBe(
			false,
		);
		expect(isStashKey(key("X", { metaKey: true, shiftKey: true }), true)).toBe(
			false,
		);
	});
	it("ghosts with Control-/ and nothing else", () => {
		expect(isGhostKey(key("/", { ctrlKey: true }))).toBe(true);
		expect(isGhostKey(key("/", { metaKey: true }))).toBe(false);
		expect(isGhostKey(key("/", { ctrlKey: true, shiftKey: true }))).toBe(false);
	});
	it("opens alternatives with Control-Shift-A on a Mac and Alt+Shift+A elsewhere", () => {
		expect(
			isAlternativesKey(key("A", { ctrlKey: true, shiftKey: true }), true),
		).toBe(true);
		expect(
			isAlternativesKey(key("A", { altKey: true, shiftKey: true }), false),
		).toBe(true);
		expect(
			isAlternativesKey(key("A", { ctrlKey: true, shiftKey: true }), false),
		).toBe(false);
	});
	it("asks for AI alternatives with Control-Shift-G on a Mac and Alt+Shift+G elsewhere", () => {
		expect(
			isAiAlternativesKey(key("G", { ctrlKey: true, shiftKey: true }), true),
		).toBe(true);
		expect(
			isAiAlternativesKey(key("G", { altKey: true, shiftKey: true }), false),
		).toBe(true);
		// Off Mac, Ctrl+Shift+G stays the browser's find previous.
		expect(
			isAiAlternativesKey(key("G", { ctrlKey: true, shiftKey: true }), false),
		).toBe(false);
		expect(isAiAlternativesKey(key("g", { ctrlKey: true }), true)).toBe(false);
	});
});

describe("format shortcuts and Vim Ctrl motions", () => {
	const key = (k: string, init: KeyboardEventInit) =>
		new KeyboardEvent("keydown", { key: k, cancelable: true, ...init });

	it("does not intercept Ctrl+B or Ctrl+I in Vim mode on non-Mac", () => {
		const actions: AppShortcutAction[] = [];
		const handle = createAppShortcutHandler(
			(action) => actions.push(action),
			() => "vim",
			false,
		);
		const bold = key("b", { ctrlKey: true });
		const italic = key("i", { ctrlKey: true });
		handle(bold);
		handle(italic);
		expect(actions).toEqual([]);
		expect(bold.defaultPrevented).toBe(false);
		expect(italic.defaultPrevented).toBe(false);
	});

	it("fires Cmd+B and Cmd+I in Vim mode on macOS", () => {
		const actions: AppShortcutAction[] = [];
		const handle = createAppShortcutHandler(
			(action) => actions.push(action),
			() => "vim",
			true,
		);
		const bold = key("b", { metaKey: true });
		const italic = key("i", { metaKey: true });
		handle(bold);
		handle(italic);
		expect(actions).toEqual([
			{ type: "format-bold" },
			{ type: "format-italic" },
		]);
		expect(bold.defaultPrevented).toBe(true);
		expect(italic.defaultPrevented).toBe(true);
	});

	it.each<Mode>([
		"rich",
		"raw",
	])("fires Ctrl+B and Ctrl+I in %s mode on non-Mac", (mode) => {
		const actions: AppShortcutAction[] = [];
		const handle = createAppShortcutHandler(
			(action) => actions.push(action),
			() => mode,
			false,
		);
		const bold = key("b", { ctrlKey: true });
		const italic = key("i", { ctrlKey: true });
		handle(bold);
		handle(italic);
		expect(actions).toEqual([
			{ type: "format-bold" },
			{ type: "format-italic" },
		]);
		expect(bold.defaultPrevented).toBe(true);
		expect(italic.defaultPrevented).toBe(true);
	});
});
