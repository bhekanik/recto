/**
 * Shared window-event names used to decouple the editor surfaces, the studio
 * shell, and the keyboard/workspace layers (the same out-of-tree signalling
 * pattern as lib/ai/summon.ts and lib/review/summon.ts). Each constant is the
 * single source of truth for both the dispatcher and the listener of an event —
 * a typo here fails loudly instead of silently no-op-ing the pair.
 */

/** CodeMirror (vim u) → studio-shell: route to the model-level undo tree. */
export const HISTORY_UNDO_EVENT = "recto:history-undo";

/** CodeMirror (vim Ctrl-r) → studio-shell: route to the model-level redo. */
export const HISTORY_REDO_EVENT = "recto:history-redo";

/** Keyboard shortcuts → active PaneEditor: switch the editing mode. */
export const SWITCH_MODE_EVENT = "recto:switch-mode";

/** Keyboard shortcuts → active PaneEditor: hand focus back to the editor. */
export const FOCUS_EDITOR_EVENT = "recto:focus-editor";

/** Workspace persistence → PaneEditor: move focus into the now-active pane. */
export const FOCUS_PANE_EVENT = "recto:focus-pane";

/** Studio-shell → active DocumentHeader: show and focus the email subject. */
export const EMAIL_FIELDS_EVENT = "recto:email-fields";

/** Studio-shell → active PaneEditor: the Lab's cuts and findings to draw. */
export const LAB_MARKS_EVENT = "recto:lab-marks";

/** PaneEditor → studio-shell: the writer changed a document's text. */
export const EDITOR_CHANGE_EVENT = "recto:editor-change";

export const SET_DOCUMENT_LANGUAGE_EVENT = "recto:set-document-language";

export function dispatchSetDocumentLanguage(lang: string): void {
	window.dispatchEvent(
		new CustomEvent<{ lang: string }>(SET_DOCUMENT_LANGUAGE_EVENT, {
			detail: { lang },
		}),
	);
}
