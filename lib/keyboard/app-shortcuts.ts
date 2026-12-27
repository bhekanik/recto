import { FOCUS_EDITOR_EVENT, SWITCH_MODE_EVENT } from "@/lib/events";
import type { Mode } from "@/lib/modes/types";
import { MODE_RING, nextMode, prevMode } from "@/lib/modes/types";

export type AppShortcutAction =
	| { type: "open-palette" }
	| { type: "open-document-switcher" }
	| { type: "new-document" }
	| { type: "switch-mode"; mode: Mode }
	| { type: "cycle-mode"; direction: "next" | "prev" }
	| { type: "split-pane"; direction: "vertical" | "horizontal" }
	| { type: "close-pane" }
	| { type: "focus-pane"; direction: "next" | "prev" }
	| { type: "focus-spatial"; direction: "left" | "right" | "up" | "down" }
	| { type: "undo" }
	| { type: "redo" }
	| { type: "checkpoint" }
	| { type: "open-undo-tree" }
	| { type: "open-version-history" }
	| { type: "copy-rich" }
	| { type: "copy-markdown" }
	| { type: "export" }
	| { type: "toggle-status" }
	| { type: "toggle-focus" }
	| { type: "toggle-typewriter" }
	| { type: "toggle-focus-dim" }
	| { type: "toggle-focus-blur" }
	| { type: "toggle-spellcheck" }
	| { type: "writing-check" }
	| { type: "next-issue" }
	| { type: "add-flag" }
	| { type: "toggle-notes" }
	| { type: "stash-in-overflow" }
	| { type: "ghost" }
	| { type: "alternatives" }
	| { type: "ai-alternatives" }
	| { type: "open-go-to-heading" }
	| { type: "toggle-outline" }
	| { type: "find-replace" }
	| { type: "format-bold" }
	| { type: "format-italic" }
	| { type: "ai-transform" }
	| { type: "ai-critique" }
	| { type: "ai-related" };

const isMac =
	typeof navigator !== "undefined" &&
	/Mac|iPhone|iPad|iPod/.test(navigator.platform);

/** ⌘K / Ctrl+K — mode command palette. */
export function isCommandPaletteKey(event: KeyboardEvent): boolean {
	const key = event.key.toLowerCase();
	if (key !== "k") return false;
	return event.metaKey || event.ctrlKey;
}

/** Cmd/Ctrl+P — document switcher. */
export function isDocumentSwitcherKey(event: KeyboardEvent): boolean {
	const key = event.key.toLowerCase();
	if (key !== "p") return false;
	return event.metaKey || event.ctrlKey;
}

/** Cmd+N (mac) / Ctrl+Alt+N (win) — new document. */
export function isNewDocumentKey(event: KeyboardEvent): boolean {
	const key = event.key.toLowerCase();
	if (key !== "n") return false;
	if (isMac) return event.metaKey && !event.altKey && !event.shiftKey;
	return event.ctrlKey && event.altKey && !event.shiftKey;
}

/**
 * ⌘; (mac) / Ctrl+; — spellcheck on or off, the key macOS gives spelling
 * everywhere else, so a checking pass is one chord away from writing.
 */
export function isSpellcheckKey(event: KeyboardEvent, mac = isMac): boolean {
	if (event.key !== ";" || event.shiftKey || event.altKey) return false;
	return mac
		? event.metaKey && !event.ctrlKey
		: event.ctrlKey && !event.metaKey;
}

/** ⌘⇧; opens the writing check, ⌘⌥; goes to the next issue (Ctrl off Mac). */
export function writingCheckChord(
	event: KeyboardEvent,
	mac = isMac,
): "writing-check" | "next-issue" | null {
	const isSemicolon =
		event.code === "Semicolon" || event.key === ";" || event.key === ":";
	const command = mac
		? event.metaKey && !event.ctrlKey
		: event.ctrlKey && !event.metaKey;
	if (!isSemicolon || !command || event.shiftKey === event.altKey) return null;
	return event.shiftKey ? "writing-check" : "next-issue";
}

/** ⌘⇧X (mac) / Ctrl+Shift+X — drop a writing flag at the caret. */
export function isAddFlagKey(event: KeyboardEvent, mac = isMac): boolean {
	if (event.key.toLowerCase() !== "x" || !event.shiftKey || event.altKey) {
		return false;
	}
	return mac
		? event.metaKey && !event.ctrlKey
		: event.ctrlKey && !event.metaKey;
}

/** ⌃⇧N (mac) / Alt+Shift+N — the notes panel (Ctrl+Shift+N is a private window). */
/** Control-Shift-X on a Mac, as in the native app; Alt+Shift+X elsewhere. */
export function isStashKey(event: KeyboardEvent, mac = isMac): boolean {
	if (event.key.toLowerCase() !== "x" || !event.shiftKey || event.metaKey) {
		return false;
	}
	return mac ? event.ctrlKey && !event.altKey : event.altKey && !event.ctrlKey;
}

/** Control-Shift-A on a Mac, as in the native app; Alt+Shift+A elsewhere. */
export function isAlternativesKey(event: KeyboardEvent, mac = isMac): boolean {
	if (event.key.toLowerCase() !== "a" || !event.shiftKey || event.metaKey) {
		return false;
	}
	return mac ? event.ctrlKey && !event.altKey : event.altKey && !event.ctrlKey;
}

/** Control-Shift-G on a Mac, as in the native app; Alt+Shift+G elsewhere. */
export function isAiAlternativesKey(
	event: KeyboardEvent,
	mac = isMac,
): boolean {
	if (event.key.toLowerCase() !== "g" || !event.shiftKey || event.metaKey) {
		return false;
	}
	return mac ? event.ctrlKey && !event.altKey : event.altKey && !event.ctrlKey;
}

/** Control-/ everywhere, as on the Mac app. */
export function isGhostKey(event: KeyboardEvent): boolean {
	return (
		event.key === "/" &&
		event.ctrlKey &&
		!event.metaKey &&
		!event.altKey &&
		!event.shiftKey
	);
}

export function isToggleNotesKey(event: KeyboardEvent, mac = isMac): boolean {
	if (event.key.toLowerCase() !== "n" || !event.shiftKey || event.metaKey) {
		return false;
	}
	return mac ? event.ctrlKey && !event.altKey : event.altKey && !event.ctrlKey;
}

function matchCtrlShift(event: KeyboardEvent, key: string): boolean {
	return (
		event.ctrlKey &&
		event.shiftKey &&
		!event.metaKey &&
		!event.altKey &&
		event.key.toLowerCase() === key
	);
}

/** Alt+1–4 direct mode jumps. */
export function matchAltModeShortcut(event: KeyboardEvent): Mode | null {
	if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
		return null;
	}
	const idx = Number.parseInt(event.key, 10);
	if (idx < 1 || idx > MODE_RING.length) return null;
	return MODE_RING[idx - 1] ?? null;
}

/** True when focus is in an overlay/plain input — where undo/redo stay native. */
function inOverlayOrInput(): boolean {
	if (typeof document === "undefined") return false;
	const ae = document.activeElement;
	if (!ae) return false;
	if (ae.closest('[role="dialog"]')) return true;
	const tag = ae.tagName;
	return tag === "INPUT" || tag === "TEXTAREA";
}

/** Cmd/Ctrl+S — checkpoint (manual tagged version). */
function isCheckpointKey(event: KeyboardEvent): boolean {
	return (
		event.key.toLowerCase() === "s" &&
		(event.metaKey || event.ctrlKey) &&
		!event.shiftKey &&
		!event.altKey
	);
}

/** Cmd/Ctrl+F — open find & replace in the active editor. */
export function isFindKey(event: KeyboardEvent): boolean {
	return (
		event.key.toLowerCase() === "f" &&
		(event.metaKey || event.ctrlKey) &&
		!event.shiftKey &&
		!event.altKey
	);
}

/**
 * Whether ⌘F / Ctrl+F should be intercepted to open find & replace. Editable
 * lenses (rich/raw/vim) intercept; the read-only preview lens falls through to
 * the browser's native page find (nothing to search in the editor there).
 */
export function shouldInterceptFind(
	event: KeyboardEvent,
	activeMode: Mode,
): boolean {
	return isFindKey(event) && activeMode !== "preview";
}

function isUndoKey(event: KeyboardEvent): boolean {
	return (
		event.key.toLowerCase() === "z" &&
		(event.metaKey || event.ctrlKey) &&
		!event.shiftKey &&
		!event.altKey
	);
}

function isRedoKey(event: KeyboardEvent): boolean {
	const mod = event.metaKey || event.ctrlKey;
	if (!mod || event.altKey) return false;
	const key = event.key.toLowerCase();
	if (key === "z" && event.shiftKey) return true; // Cmd/Ctrl+Shift+Z
	if (key === "y" && !event.shiftKey) return true; // Ctrl+Y
	return false;
}

function isFormatKey(
	event: KeyboardEvent,
	letter: "b" | "i",
	mac = isMac,
): boolean {
	if (event.key.toLowerCase() !== letter || event.shiftKey || event.altKey) {
		return false;
	}
	return mac
		? event.metaKey && !event.ctrlKey
		: event.ctrlKey && !event.metaKey;
}

/** Capture-phase handler for app-level shortcuts. */
export function createAppShortcutHandler(
	onAction: (action: AppShortcutAction) => void,
	getActiveMode: () => Mode = () => "rich",
): (event: KeyboardEvent) => void {
	return (event: KeyboardEvent) => {
		// History — model-level undo tree (engine bypass). Stay native in overlays.
		if (isCheckpointKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "checkpoint" });
			return;
		}
		// Find & replace — only in editable lenses (rich/raw/vim) and only when the
		// editor body (not the panel's own inputs or a dialog) has focus, so
		// re-pressing ⌘F inside the panel stays native. In the read-only preview
		// lens we don't intercept at all, so the browser's native page find runs.
		if (shouldInterceptFind(event, getActiveMode()) && !inOverlayOrInput()) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "find-replace" });
			return;
		}
		if (!inOverlayOrInput()) {
			if (getActiveMode() !== "preview") {
				if (isFormatKey(event, "i")) {
					event.preventDefault();
					event.stopPropagation();
					onAction({ type: "format-italic" });
					return;
				}
				if (isFormatKey(event, "b")) {
					event.preventDefault();
					event.stopPropagation();
					onAction({ type: "format-bold" });
					return;
				}
			}
			if (isRedoKey(event)) {
				event.preventDefault();
				event.stopPropagation();
				onAction({ type: "redo" });
				return;
			}
			if (isUndoKey(event)) {
				event.preventDefault();
				event.stopPropagation();
				onAction({ type: "undo" });
				return;
			}
		}
		if (matchCtrlShift(event, "u")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "open-undo-tree" });
			return;
		}
		if (matchCtrlShift(event, "h")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "open-version-history" });
			return;
		}

		// Copy / Export (document-scope; bare Cmd/Ctrl+C stays native selection copy).
		{
			const key = event.key.toLowerCase();
			const mod = event.metaKey || event.ctrlKey;
			if (mod && event.shiftKey && !event.altKey && key === "c") {
				event.preventDefault();
				event.stopPropagation();
				onAction({ type: "copy-rich" });
				return;
			}
			if (mod && event.altKey && !event.shiftKey && key === "c") {
				event.preventDefault();
				event.stopPropagation();
				onAction({ type: "copy-markdown" });
				return;
			}
		}
		if (matchCtrlShift(event, "e")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "export" });
			return;
		}
		if (matchCtrlShift(event, "s")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "toggle-status" });
			return;
		}
		if (matchCtrlShift(event, "f")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "toggle-focus" });
			return;
		}
		if (matchCtrlShift(event, "o")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "open-go-to-heading" });
			return;
		}
		if (matchCtrlShift(event, "t")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "toggle-typewriter" });
			return;
		}
		if (matchCtrlShift(event, "d")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "toggle-focus-dim" });
			return;
		}
		if (matchCtrlShift(event, "b")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "toggle-focus-blur" });
			return;
		}
		if (isSpellcheckKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "toggle-spellcheck" });
			return;
		}
		const checkChord = writingCheckChord(event);
		if (checkChord) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: checkChord });
			return;
		}
		if (isAddFlagKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "add-flag" });
			return;
		}
		if (isAlternativesKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "alternatives" });
			return;
		}
		if (isAiAlternativesKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "ai-alternatives" });
			return;
		}
		if (isGhostKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "ghost" });
			return;
		}
		if (isToggleNotesKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "toggle-notes" });
			return;
		}
		if (isStashKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "stash-in-overflow" });
			return;
		}
		// AI (plan 009) — the studio handlers no-op when AI features are disabled.
		if (matchCtrlShift(event, "i")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "ai-transform" });
			return;
		}
		if (matchCtrlShift(event, "j")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "ai-critique" });
			return;
		}
		if (matchCtrlShift(event, "k")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "ai-related" });
			return;
		}

		if (isCommandPaletteKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "open-palette" });
			return;
		}

		if (isDocumentSwitcherKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "open-document-switcher" });
			return;
		}

		if (isNewDocumentKey(event)) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "new-document" });
			return;
		}

		if (matchCtrlShift(event, "r")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "switch-mode", mode: "rich" });
			return;
		}
		if (matchCtrlShift(event, "m")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "switch-mode", mode: "raw" });
			return;
		}
		if (matchCtrlShift(event, "v")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "switch-mode", mode: "vim" });
			return;
		}
		if (matchCtrlShift(event, "p")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "switch-mode", mode: "preview" });
			return;
		}
		if (matchCtrlShift(event, "]")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "cycle-mode", direction: "next" });
			return;
		}
		if (matchCtrlShift(event, "[")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "cycle-mode", direction: "prev" });
			return;
		}
		if (matchCtrlShift(event, "arrowright")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "focus-spatial", direction: "right" });
			return;
		}
		if (matchCtrlShift(event, "arrowleft")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "focus-spatial", direction: "left" });
			return;
		}
		if (matchCtrlShift(event, "arrowup")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "focus-spatial", direction: "up" });
			return;
		}
		if (matchCtrlShift(event, "arrowdown")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "focus-spatial", direction: "down" });
			return;
		}
		if (matchCtrlShift(event, "w")) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "close-pane" });
			return;
		}

		if (isMac && event.metaKey && !event.shiftKey && event.key === "\\") {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "split-pane", direction: "horizontal" });
			return;
		}
		if (
			!isMac &&
			event.ctrlKey &&
			!event.shiftKey &&
			!event.metaKey &&
			event.key === "\\"
		) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "split-pane", direction: "horizontal" });
			return;
		}
		if (isMac && event.metaKey && event.shiftKey && event.key === "\\") {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "split-pane", direction: "vertical" });
			return;
		}
		if (
			!isMac &&
			event.ctrlKey &&
			event.shiftKey &&
			!event.metaKey &&
			event.key === "\\"
		) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "split-pane", direction: "vertical" });
			return;
		}

		const mode = matchAltModeShortcut(event);
		if (mode) {
			event.preventDefault();
			event.stopPropagation();
			onAction({ type: "switch-mode", mode });
		}
	};
}

export function resolveModeAction(
	current: Mode,
	action: Mode | "next" | "prev",
): Mode {
	if (action === "next") return nextMode(current);
	if (action === "prev") return prevMode(current);
	return action;
}

/** Dispatch mode switch to active pane editors. */
export function dispatchModeSwitch(mode: Mode): void {
	window.dispatchEvent(
		new CustomEvent(SWITCH_MODE_EVENT, { detail: { mode } }),
	);
}

/**
 * Ask the active pane's editor to take focus back. Writing is the primary action,
 * so chrome interactions (toolbar, zoom, mode, overlays) hand focus back here.
 */
export function dispatchFocusEditor(): void {
	window.dispatchEvent(new CustomEvent(FOCUS_EDITOR_EVENT));
}
