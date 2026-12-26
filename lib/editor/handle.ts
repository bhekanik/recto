import type { CheckSurface } from "@/lib/editor/checks";
import type { FlagEditing } from "@/lib/editor/flags";
import type { FormatCommand } from "@/lib/editor/format";
import type { TextSnapshot } from "@/lib/editor/text-snapshot";
import type { CaretPosition } from "@/lib/modes/types";

export type EditorChange = {
	structural?: boolean;
};

export const SELECTION_NOT_FOUND =
	"Recto can't tell exactly which text is selected. Select whole words or paragraphs and try again.";

/** Shared editor surface API for sync and mode switching. */
export type EditorHandle = {
	/**
	 * True when `seed` is a no-op because this surface cannot hold text — the
	 * preview lens. Callers that need a projection to actually land (remote
	 * reconciliation) must defer rather than believe they seeded it.
	 */
	readOnly?: boolean;
	reportLastEdit?: () => void;
	hasUnreportedEdit?: () => boolean;
	isEdited?: () => boolean;
	seed: (markdown: string, opts?: { programmatic?: boolean }) => void;
	getCanonicalMarkdown: () => string;
	getTextSnapshot?: () => TextSnapshot;
	exportCaret: () => CaretPosition;
	/**
	 * The caret as a UTF-16 offset into `getCanonicalMarkdown()`, for handing
	 * the writer's place to another app. Null when it can't be told.
	 */
	getMarkdownCaret?: () => number | null;
	getMarkdownSelection?: () => { from: number; to: number } | null;
	importCaret: (caret: CaretPosition) => void;
	/** Put the caret where `offset` falls in `markdown`, another form of the text shown here. */
	importMarkdownCaret?: (markdown: string, offset: number) => void;
	/** Select this range of `getCanonicalMarkdown()` and bring its end to the middle of the page. */
	showRange?: (from: number, to: number) => void;
	focus: () => void;
	isFocused: () => boolean;
	getRootElement: () => HTMLElement | null;
	/** Apply a formatting command (from the top toolbar / floating bar). */
	runFormat: (command: FormatCommand, opts?: { href?: string }) => void;
	/**
	 * Serialize the current selection to canonical Markdown, or `null` when the
	 * selection is empty. Rich (Milkdown) editors implement this so the AI
	 * transform can read the selected text without a ProseMirror-position →
	 * markdown-offset map; CodeMirror surfaces use `getMarkdownSelection` instead
	 * and may omit it.
	 */
	getSelectedMarkdown?: () => string | null;
	/**
	 * Markdown of the heading-bounded section holding the caret. Related-passage
	 * search queries with it: what the writer is working on now, not the head of
	 * the document.
	 */
	getCaretSectionMarkdown?: () => string | null;
	/** Writing flags in this surface; absent where the text can't be edited. */
	flags?: FlagEditing;
	metaphor?: {
		reveal: () => void;
		flagPlace: (
			markdown: string,
			range: { from: number; to: number },
			note: string,
		) => number | null;
	};
	/** Writing-check marks and fixes; absent where the text can't be edited. */
	checks?: CheckSurface;
	/** Capture selected Markdown and its replacement transaction from one editor state. */
	captureAiSelection?: () => {
		markdown: string;
		replace: (replacement: string) => string | null;
	} | null;
};

/** Read-only preview — no editing surface. */
export function createPreviewHandle(getMarkdown: () => string): EditorHandle {
	return {
		readOnly: true,
		seed() {},
		getCanonicalMarkdown: getMarkdown,
		exportCaret: () => ({ offset: 0, anchor: 0, head: 0 }),
		importCaret() {},
		focus() {},
		isFocused: () => false,
		getRootElement: () => null,
		runFormat() {},
	};
}
