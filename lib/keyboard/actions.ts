/**
 * The single application action registry (blueprint 13 §7.3.4). The capture-phase
 * chord handler and the cmdk command palette both surface these — one
 * implementation per action, two surfaces. The palette reads the shortcut hints
 * from here so they always match the real chord.
 */

export type ActionSection =
	| "Documents"
	| "Writing view"
	| "Format"
	| "Side by side"
	| "Find your way"
	| "History"
	| "Notes and review"
	| "Assist"
	| "Copy and export"
	| "Display"
	| "Colours";

export type ActionId =
	| "new-document"
	| "open-document"
	| "rename-document"
	| "delete-document"
	| "open-in-mac-app"
	| "download-mac-app"
	| "view-source"
	| "mode-rich"
	| "mode-raw"
	| "mode-vim"
	| "mode-preview"
	| "cycle-next"
	| "cycle-prev"
	| "split-v"
	| "split-h"
	| "close-pane"
	| "focus-next"
	| "focus-prev"
	| "go-to-heading"
	| "toggle-outline"
	| "checkpoint"
	| "undo-tree"
	| "version-history"
	| "undo"
	| "redo"
	| "manage-sharing"
	| "review-surface"
	| "toggle-comments"
	| "add-comment"
	| "add-flag"
	| "toggle-notes"
	| "toggle-overflow"
	| "stash-in-overflow"
	| "ghost"
	| "alternatives"
	| "ai-alternatives"
	| "lab-opening"
	| "lab-clarity"
	| "lab-voice"
	| "lab-proofread"
	| "lab-tone"
	| "lab-metaphors"
	| "lab-trim-10"
	| "lab-trim-20"
	| "lab-trim-30"
	| "lab-trim-50"
	| "ai-transform"
	| "ai-critique"
	| "ai-related"
	| "ai-reindex"
	| "toggle-ai"
	| "toggle-transform-mode"
	| "copy-rich"
	| "copy-markdown"
	| "export-md"
	| "export-html"
	| "export-docx"
	| "find-replace"
	| "toggle-sheet"
	| "toggle-compact-status"
	| "toggle-notes-pin"
	| "toggle-status"
	| "toggle-focus"
	| "toggle-font"
	| "zoom-in"
	| "zoom-out"
	| "zoom-reset"
	| "toggle-spellcheck"
	| "toggle-lint"
	| "writing-check"
	| "next-issue"
	| "piece-lang-default"
	| "piece-lang-british"
	| "piece-lang-american"
	| "piece-lang-australian"
	| "piece-lang-canadian"
	| "piece-lang-indian"
	| "default-lang-auto"
	| "default-lang-british"
	| "default-lang-american"
	| "default-lang-australian"
	| "default-lang-canadian"
	| "default-lang-indian"
	| "toggle-lint-passive"
	| "toggle-lint-readability"
	| "toggle-lint-adverb"
	| "toggle-lint-weasel"
	| "toggle-smart-paste"
	| "toggle-toolbar"
	| "toggle-typewriter"
	| "toggle-focus-dim"
	| "toggle-focus-blur"
	| "toggle-quiet-chrome"
	| FormatActionId
	| "cycle-dim-scope"
	| "toggle-email-preview"
	| "edit-email-fields"
	| "show-shortcuts"
	| "toggle-assist"
	| "set-goal"
	| "toggle-goal-style"
	| "toggle-goal-scope"
	| "appearance-system"
	| "appearance-light"
	| "appearance-dark"
	| "theme-twilight"
	| "theme-aurora"
	| "theme-dawn"
	| "theme-moonlit";

/** The formatting toolbar's commands, as `format-<command>` (the Mac app's ids). */
export type FormatActionId =
	| "format-bold"
	| "format-italic"
	| "format-strike"
	| "format-code"
	| "format-link"
	| "format-paragraph"
	| "format-h1"
	| "format-h2"
	| "format-h3"
	| "format-quote"
	| "format-bulletList"
	| "format-orderedList"
	| "format-codeBlock";

export type ActionDef = {
	id: ActionId;
	label: string;
	section: ActionSection;
	aliases?: string[];
	shortcut: { mac: string; other: string };
	toggle?: { whenOff: string; whenOn: string };
	inPalette?: false;
};

const M = "⌘";
const S = "⇧";
const A = "⌥";

/**
 * The formatting toolbar's buttons, in its order. The chords are Milkdown's
 * (commonmark + gfm keymaps), so they apply in the Rich lens. Code block shows
 * none: Milkdown's Mod-Alt-C never reaches the editor, because the capture-phase
 * handler takes ⌘⌥C for Copy as Markdown.
 */
const FORMAT_ACTIONS: ActionDef[] = (
	[
		["format-bold", "Bold", "B", ""],
		["format-italic", "Italic", "I", ""],
		["format-strike", "Strikethrough", "X", "alt"],
		["format-code", "Inline code", "E", ""],
		["format-link", "Add link…", "", ""],
		["format-paragraph", "Normal text", "0", "alt"],
		["format-h1", "Heading 1", "1", "alt"],
		["format-h2", "Heading 2", "2", "alt"],
		["format-h3", "Heading 3", "3", "alt"],
		["format-quote", "Quote", "B", "shift"],
		["format-bulletList", "Bullet list", "8", "alt"],
		["format-orderedList", "Numbered list", "7", "alt"],
		["format-codeBlock", "Code block", "", ""],
	] as const
).map(([id, label, key, extra]) => ({
	id,
	label,
	section: "Format",
	aliases: ["format", "markdown"],
	shortcut: key
		? {
				mac: `${extra === "alt" ? A : extra === "shift" ? S : ""}${M}${key}`,
				other: `Ctrl+${extra === "alt" ? "Alt+" : extra === "shift" ? "Shift+" : ""}${key}`,
			}
		: { mac: "", other: "" },
}));

export const ACTIONS: ActionDef[] = [
	{
		id: "new-document",
		label: "New document",
		section: "Documents",
		aliases: ["write", "blank", "create", "add"],
		shortcut: { mac: `${M}N`, other: "Ctrl+Alt+N" },
	},
	{
		id: "open-document",
		label: "Open document…",
		section: "Documents",
		aliases: ["switch", "documents", "browse", "list"],
		shortcut: { mac: `${M}P`, other: "Ctrl+P" },
	},
	{
		id: "rename-document",
		label: "Rename document…",
		section: "Documents",
		aliases: ["title", "name"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "delete-document",
		label: "Delete document…",
		section: "Documents",
		aliases: ["remove", "trash", "bin"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "open-in-mac-app",
		label: "Open in Recto app",
		section: "Documents",
		aliases: ["mac", "desktop", "native"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "download-mac-app",
		label: "Download Recto for Mac",
		section: "Documents",
		aliases: ["mac", "desktop", "native", "install", "app"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "view-source",
		label: "View source on GitHub",
		section: "Documents",
		aliases: ["github", "open source", "code", "repository", "license"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "mode-rich",
		label: "Write in rich text",
		section: "Writing view",
		aliases: ["formatted", "mode", "view", "switch", "wysiwyg", "rich"],
		shortcut: { mac: "Ctrl+⇧+R", other: "Ctrl+Shift+R" },
	},
	{
		id: "mode-raw",
		label: "Write in Markdown",
		section: "Writing view",
		aliases: [
			"mode",
			"view",
			"switch",
			"plain text",
			"markdown",
			"source",
			"raw",
		],
		shortcut: { mac: "Ctrl+⇧+M", other: "Ctrl+Shift+M" },
	},
	{
		id: "mode-vim",
		label: "Write in Vim",
		section: "Writing view",
		aliases: ["mode", "view", "switch", "keyboard", "modal"],
		shortcut: { mac: "Ctrl+⇧+V", other: "Ctrl+Shift+V" },
	},
	{
		id: "mode-preview",
		label: "Preview",
		section: "Writing view",
		aliases: ["mode", "view", "switch", "read", "rendered", "pv"],
		shortcut: { mac: "Ctrl+⇧+P", other: "Ctrl+Shift+P" },
	},
	{
		id: "cycle-next",
		label: "Next writing view",
		section: "Writing view",
		shortcut: { mac: "Ctrl+⇧+]", other: "Ctrl+Shift+]" },
		inPalette: false,
	},
	{
		id: "cycle-prev",
		label: "Previous writing view",
		section: "Writing view",
		shortcut: { mac: "Ctrl+⇧+[", other: "Ctrl+Shift+[" },
		inPalette: false,
	},
	...FORMAT_ACTIONS,
	{
		id: "split-v",
		label: "Open side by side",
		section: "Side by side",
		aliases: [
			"split",
			"two documents",
			"compare",
			"next to",
			"column",
			"right",
		],
		shortcut: { mac: `${M}\\`, other: "Ctrl+\\" },
	},
	{
		id: "split-h",
		label: "Open one above the other",
		section: "Side by side",
		aliases: ["split", "stack", "row", "below"],
		shortcut: { mac: `${M}${S}\\`, other: "Ctrl+Shift+\\" },
	},
	{
		id: "close-pane",
		label: "Close this side",
		section: "Side by side",
		aliases: ["split", "pane", "close"],
		// Ctrl+Shift+W on every platform — ⌘⇧W is reserved by the browser (close window).
		shortcut: { mac: "Ctrl+⇧+W", other: "Ctrl+Shift+W" },
	},
	{
		id: "focus-next",
		label: "Go to the next side",
		section: "Side by side",
		aliases: ["split", "pane"],
		shortcut: { mac: "Ctrl+⇧+→", other: "Ctrl+Shift+→" },
	},
	{
		id: "focus-prev",
		label: "Go to the previous side",
		section: "Side by side",
		aliases: ["split", "pane"],
		shortcut: { mac: "Ctrl+⇧+←", other: "Ctrl+Shift+←" },
	},
	{
		id: "go-to-heading",
		label: "Go to heading…",
		section: "Find your way",
		aliases: ["outline", "jump", "heading", "section", "toc"],
		shortcut: { mac: "Ctrl+⇧+O", other: "Ctrl+Shift+O" },
	},
	{
		id: "toggle-outline",
		label: "Outline",
		section: "Find your way",
		aliases: [
			"headings",
			"structure",
			"outline",
			"table of contents",
			"toc",
			"sidebar",
		],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Show outline", whenOn: "Hide outline" },
	},
	{
		id: "checkpoint",
		label: "Save a version…",
		section: "History",
		aliases: ["version", "checkpoint", "name", "tag", "save", "snapshot"],
		shortcut: { mac: `${M}S`, other: "Ctrl+S" },
	},
	{
		id: "undo-tree",
		label: "Show all edits",
		section: "History",
		aliases: ["undo tree", "timeline", "history", "branches"],
		shortcut: { mac: "Ctrl+⇧+U", other: "Ctrl+Shift+U" },
	},
	{
		id: "version-history",
		label: "Show version history",
		section: "History",
		aliases: ["restore", "older", "versions"],
		shortcut: { mac: "Ctrl+⇧+H", other: "Ctrl+Shift+H" },
	},
	{
		id: "undo",
		label: "Undo",
		section: "History",
		shortcut: { mac: `${M}Z`, other: "Ctrl+Z" },
	},
	{
		id: "redo",
		label: "Redo",
		section: "History",
		shortcut: { mac: `${M}${S}Z`, other: "Ctrl+Y" },
	},
	{
		id: "manage-sharing",
		label: "Share document…",
		section: "Notes and review",
		aliases: [
			"people",
			"link",
			"share",
			"invite",
			"collaborate",
			"reviewer",
			"comment access",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "review-surface",
		label: "Review suggestions…",
		section: "Notes and review",
		aliases: [
			"review",
			"suggestions",
			"branches",
			"accept",
			"reject",
			"changes",
			"feedback",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "toggle-comments",
		label: "Comments",
		section: "Notes and review",
		aliases: [
			"reviewers",
			"comments",
			"notes",
			"feedback",
			"annotations",
			"review",
		],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Show comments", whenOn: "Hide comments" },
	},
	{
		id: "add-comment",
		label: "Comment on selection",
		section: "Notes and review",
		aliases: ["comment", "annotate", "note", "leave a comment"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "add-flag",
		label: "Flag this spot…",
		section: "Notes and review",
		aliases: ["flag", "tk", "placeholder", "missing", "note", "later", "todo"],
		shortcut: { mac: `${M}${S}X`, other: "Ctrl+Shift+X" },
	},
	{
		id: "toggle-notes-pin",
		toggle: { whenOff: "Keep notes open", whenOn: "Stop keeping notes open" },
		label: "Keep notes open",
		section: "Notes and review",
		aliases: ["pin", "flags", "revision"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "toggle-notes",
		label: "Notes",
		section: "Notes and review",
		aliases: ["notes to self", "notes", "flags", "missing", "todo", "tk"],
		// Off Mac, Ctrl+Shift+N is the browser's private window.
		shortcut: { mac: "Ctrl+⇧+N", other: "Alt+Shift+N" },
		toggle: { whenOff: "Show notes", whenOn: "Hide notes" },
	},
	{
		id: "toggle-overflow",
		label: "Overflow",
		section: "Notes and review",
		aliases: [
			"scraps",
			"spare",
			"scratchpad",
			"notes",
			"overflow",
			"spare paragraphs",
		],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Show Overflow", whenOn: "Hide Overflow" },
	},
	{
		id: "stash-in-overflow",
		label: "Move selection to Overflow",
		section: "Notes and review",
		aliases: [
			"stash",
			"set aside",
			"move to overflow",
			"scratchpad",
			"cut for later",
		],
		// Off Mac, Ctrl+Shift+X is Flag this spot.
		shortcut: { mac: "Ctrl+⇧+X", other: "Alt+Shift+X" },
	},
	{
		id: "ghost",
		label: "Leave selection out, or put it back",
		section: "Notes and review",
		aliases: [
			"exclude",
			"ghost",
			"dim",
			"set aside",
			"hide",
			"revive",
			"fade",
			"maybe cut",
		],
		shortcut: { mac: "Ctrl+/", other: "Ctrl+/" },
	},
	{
		id: "alternatives",
		label: "Try other wordings",
		section: "Notes and review",
		aliases: [
			"alternative",
			"alternatives",
			"wordings",
			"synonyms",
			"other words",
			"variants",
			"compare",
		],
		// Off Mac, Ctrl+Shift+A is the browser's tab search.
		shortcut: { mac: "Ctrl+⇧+A", other: "Alt+Shift+A" },
	},
	{
		id: "ai-alternatives",
		label: "Suggest wordings",
		section: "Assist",
		aliases: [
			"suggest",
			"wordings",
			"synonyms",
			"alternatives",
			"other words",
			"ai",
		],
		// Off Mac, Ctrl+Shift+G is the browser's find previous.
		shortcut: { mac: "Ctrl+⇧+G", other: "Alt+Shift+G" },
	},
	{
		id: "lab-opening",
		label: "Review the opening",
		section: "Assist",
		aliases: [
			"improve",
			"feedback",
			"lab",
			"opening",
			"intro",
			"hook",
			"first paragraph",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "lab-clarity",
		label: "Find confusing passages",
		section: "Assist",
		aliases: [
			"feedback",
			"lab",
			"clarity",
			"confusing",
			"unclear",
			"hard to follow",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "lab-voice",
		label: "Check voice and phrasing",
		section: "Assist",
		aliases: [
			"feedback",
			"style",
			"lab",
			"voice",
			"tone",
			"phrasing",
			"register",
			"cliche",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "lab-proofread",
		label: "Proofread",
		section: "Assist",
		aliases: ["lab", "proofread", "grammar", "spelling", "errors", "typos"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "lab-tone",
		label: "Check the tone",
		section: "Assist",
		aliases: ["lab", "tone", "sounds like", "formal", "friendly", "mood"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "lab-metaphors",
		label: "Find the metaphors",
		section: "Assist",
		aliases: ["lab", "metaphor", "simile", "imagery", "figurative", "idiom"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "lab-trim-10",
		label: "Shorten by a tenth",
		section: "Assist",
		aliases: ["trim", "tighten", "shorten", "cut", "10%"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "lab-trim-20",
		label: "Shorten by a fifth",
		section: "Assist",
		aliases: ["trim", "tighten", "shorten", "cut", "20%"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "lab-trim-30",
		label: "Shorten by a third",
		section: "Assist",
		aliases: ["trim", "tighten", "shorten", "cut", "30%"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "lab-trim-50",
		label: "Shorten by half",
		section: "Assist",
		aliases: ["trim", "halve", "shorten", "cut", "50%"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "ai-transform",
		label: "Rewrite selection…",
		section: "Assist",
		aliases: [
			"improve",
			"change tone",
			"shorten",
			"rewrite",
			"tighten",
			"expand",
			"fix grammar",
			"edit",
			"ai",
		],
		shortcut: { mac: "Ctrl+⇧+I", other: "Ctrl+Shift+I" },
	},
	{
		id: "ai-critique",
		label: "Review the whole draft",
		section: "Assist",
		aliases: [
			"review",
			"feedback",
			"ai review",
			"comments",
			"critique",
			"notes",
			"ai",
		],
		shortcut: { mac: "Ctrl+⇧+J", other: "Ctrl+Shift+J" },
	},
	{
		id: "ai-related",
		label: "Find related passages",
		section: "Assist",
		aliases: ["rag", "search drafts", "related", "similar", "ai"],
		shortcut: { mac: "Ctrl+⇧+K", other: "Ctrl+Shift+K" },
	},
	{
		id: "ai-reindex",
		label: "Refresh related passages",
		section: "Assist",
		aliases: ["embed", "index", "reindex", "rag", "ai"],
		shortcut: { mac: "", other: "" },
		inPalette: false,
	},
	{
		id: "toggle-ai",
		label: "Assist",
		section: "Assist",
		aliases: [
			"artificial intelligence",
			"assistant",
			"enable ai",
			"disable ai",
			"ai off",
			"ai on",
		],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Turn on Assist", whenOn: "Turn off Assist" },
	},
	{
		id: "toggle-assist",
		label: "Assist panel",
		section: "Assist",
		aliases: ["ai", "suggestions", "help"],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Show Assist", whenOn: "Hide Assist" },
	},
	{
		id: "toggle-transform-mode",
		label: "Ask before a rewrite is kept",
		section: "Assist",
		aliases: ["transform mode", "pending", "replace", "confirm", "ai"],
		shortcut: { mac: "", other: "" },
		inPalette: false,
	},
	{
		id: "copy-rich",
		label: "Copy as rich text",
		section: "Copy and export",
		aliases: ["html", "clipboard"],
		shortcut: { mac: `${M}${S}C`, other: "Ctrl+Shift+C" },
	},
	{
		id: "copy-markdown",
		label: "Copy as Markdown",
		section: "Copy and export",
		aliases: ["source"],
		shortcut: { mac: `${M}${A}C`, other: "Ctrl+Alt+C" },
	},
	{
		id: "export-md",
		label: "Export Markdown (.md)",
		section: "Copy and export",
		aliases: ["download", "save as", "file", "download markdown"],
		shortcut: { mac: "Ctrl+⇧+E", other: "Ctrl+Shift+E" },
	},
	{
		id: "export-html",
		label: "Export web page (.html)",
		section: "Copy and export",
		aliases: ["download", "save as", "file", "rich text", "download html"],
		shortcut: { mac: "Ctrl+⇧+E", other: "Ctrl+Shift+E" },
	},
	{
		id: "export-docx",
		label: "Export Word document (.docx)",
		section: "Copy and export",
		aliases: ["download", "save as", "file", "download docx", "word"],
		shortcut: { mac: "Ctrl+⇧+E", other: "Ctrl+Shift+E" },
	},
	{
		id: "find-replace",
		label: "Find and replace…",
		section: "Display",
		aliases: ["search", "replace", "regex", "find"],
		shortcut: { mac: `${M}F`, other: "Ctrl+F" },
	},
	{
		id: "toggle-sheet",
		toggle: {
			whenOff: "Show the page as a sheet",
			whenOn: "Show the page without a sheet",
		},
		label: "Page sheet",
		section: "Display",
		aliases: ["paper", "background", "atmosphere"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "toggle-compact-status",
		toggle: {
			whenOff: "Use a compact status bar",
			whenOn: "Show display controls in the status bar",
		},
		label: "Compact status bar",
		section: "Display",
		aliases: ["display controls", "inline"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "toggle-status",
		label: "Status bar",
		section: "Display",
		aliases: ["word count"],
		shortcut: { mac: "Ctrl+⇧+S", other: "Ctrl+Shift+S" },
		toggle: { whenOff: "Show status bar", whenOn: "Hide status bar" },
	},
	{
		id: "toggle-focus",
		label: "Full-screen writing",
		section: "Display",
		aliases: [
			"minimal",
			"hide everything",
			"focus",
			"distraction-free",
			"zen",
			"fullscreen",
		],
		shortcut: { mac: "Ctrl+⇧+F", other: "Ctrl+Shift+F" },
		toggle: { whenOff: "Write full screen", whenOn: "Leave full screen" },
	},
	{
		id: "toggle-font",
		label: "Serif typeface",
		section: "Display",
		aliases: ["reading font", "serif", "sans", "typeface", "font"],
		shortcut: { mac: "", other: "" },
		toggle: {
			whenOff: "Use a serif typeface",
			whenOn: "Use a sans-serif typeface",
		},
	},
	{
		id: "zoom-in",
		label: "Make text larger",
		section: "Display",
		aliases: ["increase", "zoom", "zoom in", "bigger text", "larger"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "zoom-out",
		label: "Make text smaller",
		section: "Display",
		aliases: ["decrease", "zoom", "zoom out", "smaller text"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "zoom-reset",
		label: "Reset text size",
		section: "Display",
		aliases: ["zoom 100", "default size"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "toggle-spellcheck",
		label: "Spelling and grammar",
		section: "Display",
		aliases: ["spellcheck", "typos", "punctuation", "squiggles"],
		shortcut: { mac: `${M};`, other: "Ctrl+;" },
		toggle: {
			whenOff: "Turn on spelling and grammar check",
			whenOn: "Turn off spelling and grammar check",
		},
	},
	{
		id: "toggle-lint",
		label: "Style check",
		section: "Display",
		aliases: [
			"passive voice",
			"adverbs",
			"weasel words",
			"readability",
			"grammar",
			"lint",
			"prose",
		],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Turn on style check", whenOn: "Turn off style check" },
	},
	{
		id: "writing-check",
		label: "Writing check",
		section: "Notes and review",
		aliases: [
			"spelling",
			"grammar",
			"style",
			"readability",
			"grade",
			"dictionary",
			"proofread",
		],
		shortcut: { mac: `${S}${M};`, other: "Ctrl+Shift+;" },
		toggle: {
			whenOff: "Show writing check",
			whenOn: "Hide writing check",
		},
	},
	{
		id: "next-issue",
		label: "Go to the next issue",
		section: "Notes and review",
		aliases: [
			"next error",
			"next suggestion",
			"fix",
			"spelling",
			"grammar",
			"correct",
		],
		shortcut: { mac: `${A}${M};`, other: "Ctrl+Alt+;" },
	},
	{
		id: "piece-lang-default",
		label: "Piece language: use default",
		section: "Display",
		aliases: ["language", "english", "spelling", "dialect", "variety", "piece"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "piece-lang-british",
		label: "Piece language: British English",
		section: "Display",
		aliases: ["language", "uk", "en-gb", "spelling", "dialect", "british"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "piece-lang-american",
		label: "Piece language: American English",
		section: "Display",
		aliases: ["language", "us", "en-us", "spelling", "dialect", "american"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "piece-lang-australian",
		label: "Piece language: Australian English",
		section: "Display",
		aliases: ["language", "au", "en-au", "spelling", "dialect", "australian"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "piece-lang-canadian",
		label: "Piece language: Canadian English",
		section: "Display",
		aliases: ["language", "ca", "en-ca", "spelling", "dialect", "canadian"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "piece-lang-indian",
		label: "Piece language: Indian English",
		section: "Display",
		aliases: ["language", "in", "en-in", "spelling", "dialect", "indian"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "default-lang-auto",
		label: "Default language: match browser",
		section: "Display",
		aliases: ["default language", "english", "spelling", "dialect", "auto"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "default-lang-british",
		label: "Default language: British English",
		section: "Display",
		aliases: [
			"default language",
			"uk",
			"en-gb",
			"spelling",
			"dialect",
			"british",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "default-lang-american",
		label: "Default language: American English",
		section: "Display",
		aliases: [
			"default language",
			"us",
			"en-us",
			"spelling",
			"dialect",
			"american",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "default-lang-australian",
		label: "Default language: Australian English",
		section: "Display",
		aliases: [
			"default language",
			"au",
			"en-au",
			"spelling",
			"dialect",
			"australian",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "default-lang-canadian",
		label: "Default language: Canadian English",
		section: "Display",
		aliases: [
			"default language",
			"ca",
			"en-ca",
			"spelling",
			"dialect",
			"canadian",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "default-lang-indian",
		label: "Default language: Indian English",
		section: "Display",
		aliases: [
			"default language",
			"in",
			"en-in",
			"spelling",
			"dialect",
			"indian",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "toggle-lint-passive",
		label: "Style check: passive voice",
		section: "Display",
		aliases: ["passive", "lint", "prose"],
		shortcut: { mac: "", other: "" },
		toggle: {
			whenOff: "Mark passive voice",
			whenOn: "Stop marking passive voice",
		},
	},
	{
		id: "toggle-lint-readability",
		label: "Style check: hard sentences",
		section: "Display",
		aliases: ["readability", "hard to read", "lint", "prose"],
		shortcut: { mac: "", other: "" },
		toggle: {
			whenOff: "Mark hard-to-read sentences",
			whenOn: "Stop marking hard-to-read sentences",
		},
	},
	{
		id: "toggle-lint-adverb",
		label: "Style check: adverbs",
		section: "Display",
		aliases: ["adverb", "lint", "prose"],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Mark adverbs", whenOn: "Stop marking adverbs" },
	},
	{
		id: "toggle-lint-weasel",
		label: "Style check: wordy and vague words",
		section: "Display",
		aliases: ["vague", "wordy", "weasel", "lint", "prose"],
		shortcut: { mac: "", other: "" },
		toggle: {
			whenOff: "Mark wordy and vague words",
			whenOn: "Stop marking wordy and vague words",
		},
	},
	{
		id: "toggle-smart-paste",
		label: "Tidy pasted text",
		section: "Display",
		aliases: [
			"formatting",
			"html",
			"paste",
			"clean paste",
			"word",
			"google docs",
		],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Turn on tidy paste", whenOn: "Turn off tidy paste" },
	},
	{
		id: "toggle-toolbar",
		label: "Formatting toolbar",
		section: "Display",
		aliases: ["toolbar", "bold", "buttons", "top toolbar", "format bar"],
		shortcut: { mac: "", other: "" },
		toggle: {
			whenOff: "Show formatting toolbar",
			whenOn: "Hide formatting toolbar",
		},
	},
	{
		id: "toggle-typewriter",
		label: "Typewriter scrolling",
		section: "Display",
		aliases: ["typewriter", "center line", "scroll", "focus"],
		shortcut: { mac: "Ctrl+⇧+T", other: "Ctrl+Shift+T" },
		toggle: {
			whenOff: "Turn on typewriter scrolling",
			whenOn: "Turn off typewriter scrolling",
		},
	},
	{
		id: "toggle-focus-dim",
		label: "Dim other text",
		section: "Display",
		aliases: ["focus", "dim", "focus text", "highlight current", "spotlight"],
		shortcut: { mac: "Ctrl+⇧+D", other: "Ctrl+Shift+D" },
		toggle: {
			whenOff: "Turn on text dimming",
			whenOn: "Turn off text dimming",
		},
	},
	{
		id: "toggle-focus-blur",
		label: "Blur other text",
		section: "Display",
		aliases: ["blur", "typewriter", "focus", "current line", "zen"],
		shortcut: { mac: "Ctrl+⇧+B", other: "Ctrl+Shift+B" },
		toggle: { whenOff: "Turn on text blur", whenOn: "Turn off text blur" },
	},
	{
		id: "toggle-quiet-chrome",
		label: "Fade the bars while typing",
		section: "Display",
		aliases: ["fade", "hide toolbar", "distraction", "quiet"],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Turn on fading bars", whenOn: "Turn off fading bars" },
	},
	{
		id: "cycle-dim-scope",
		label: "Dimming keeps the paragraph",
		section: "Display",
		aliases: ["sentence", "paragraph", "scope", "dim scope"],
		shortcut: { mac: "", other: "" },
		toggle: {
			whenOff: "Dim all but this paragraph",
			whenOn: "Dim all but this sentence",
		},
	},
	{
		id: "toggle-email-preview",
		label: "Email preview",
		section: "Display",
		aliases: ["mail", "email", "newsletter", "inbox", "preheader", "subject"],
		shortcut: { mac: "", other: "" },
		toggle: { whenOff: "Preview as an email", whenOn: "Preview as a document" },
	},
	{
		id: "edit-email-fields",
		label: "Add an email subject…",
		section: "Display",
		aliases: ["email", "newsletter", "subject line", "preview text", "inbox"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "set-goal",
		label: "Set a word goal…",
		section: "Display",
		aliases: [
			"daily",
			"target",
			"goal",
			"words",
			"ulysses",
			"scrivener",
			"streak",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "toggle-goal-style",
		label: "Goal as a bar",
		section: "Display",
		aliases: ["ring", "bar", "goal style", "progress"],
		shortcut: { mac: "", other: "" },
		inPalette: false,
	},
	{
		id: "toggle-goal-scope",
		label: "Goal for the day",
		section: "Display",
		aliases: ["daily goal", "document goal", "goal scope"],
		shortcut: { mac: "", other: "" },
		inPalette: false,
	},
	{
		id: "show-shortcuts",
		label: "Show keyboard shortcuts",
		section: "Display",
		aliases: ["keys", "hotkeys", "help", "commands"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "appearance-system",
		label: "Match system appearance",
		section: "Colours",
		aliases: [
			"mode",
			"auto",
			"light",
			"dark",
			"system",
			"os",
			"prefers-color-scheme",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "appearance-light",
		label: "Use light appearance",
		section: "Colours",
		aliases: ["mode", "theme", "light", "paper", "day", "white", "bright"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "appearance-dark",
		label: "Use dark appearance",
		section: "Colours",
		aliases: ["mode", "theme", "dark", "night", "twilight"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "theme-twilight",
		label: "Use Twilight colours",
		section: "Colours",
		aliases: [
			"theme",
			"indigo",
			"periwinkle",
			"calm",
			"appearance",
			"palette",
			"colour",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "theme-aurora",
		label: "Use Aurora colours",
		section: "Colours",
		aliases: [
			"theme",
			"teal",
			"aqua",
			"mint",
			"appearance",
			"palette",
			"colour",
		],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "theme-dawn",
		label: "Use Dawn colours",
		section: "Colours",
		aliases: ["theme", "rose", "lavender", "appearance", "palette", "colour"],
		shortcut: { mac: "", other: "" },
	},
	{
		id: "theme-moonlit",
		label: "Use Moonlit colours",
		section: "Colours",
		aliases: [
			"theme",
			"silver",
			"cyan",
			"minimal",
			"appearance",
			"palette",
			"colour",
		],
		shortcut: { mac: "", other: "" },
	},
];

export const SECTION_ORDER: ActionSection[] = [
	"Documents",
	"Writing view",
	"Format",
	"Side by side",
	"Find your way",
	"History",
	"Notes and review",
	"Assist",
	"Copy and export",
	"Display",
	"Colours",
];

const isMac =
	typeof navigator !== "undefined" &&
	/Mac|iPhone|iPad|iPod/.test(navigator.platform);

export function shortcutHint(def: ActionDef): string {
	return isMac ? def.shortcut.mac : def.shortcut.other;
}

/**
 * A tooltip that teaches the chord: "Bold (⌘B)", or the text alone when the
 * action has none.
 */
export function withShortcut(text: string, id: ActionId): string {
	const def = ACTIONS.find((action) => action.id === id);
	const hint = def ? shortcutHint(def) : "";
	return hint ? `${text} (${hint})` : text;
}

export type ActionState = Partial<Record<ActionId, boolean>>;

export function actionLabel(def: ActionDef, state: ActionState): string {
	if (!def.toggle) return def.label;
	return state[def.id] ? def.toggle.whenOn : def.toggle.whenOff;
}
