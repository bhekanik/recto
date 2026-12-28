"use client";

import { history, historyKeymap, standardKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { openSearchPanel, search, searchKeymap } from "@codemirror/search";
import {
	ChangeSet,
	Compartment,
	EditorState,
	type Extension,
	MapMode,
	type Text,
	Transaction,
} from "@codemirror/state";
import {
	Decoration,
	type DecorationSet,
	drawSelection,
	EditorView,
	keymap,
	ViewPlugin,
	type ViewUpdate,
} from "@codemirror/view";
import { getCM, Vim, vim } from "@replit/codemirror-vim";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { BridgeSession } from "@/lib/bridge/coordinator";
import { bridgeOrigin } from "@/lib/bridge/protocol";
import { applyEdits, carryEdits, carryOffset } from "@/lib/editor/carry-edits";
import { blocksInRamp, focusBlurStyle } from "@/lib/editor/focus-blur";
import { activeFocusRange, type FocusScope } from "@/lib/editor/focus-range";
import type { FormatCommand } from "@/lib/editor/format";
import type { EditorChange, EditorHandle } from "@/lib/editor/handle";
import { HeldPlaces } from "@/lib/editor/held-places";
import { tellImagePlaceIsGone } from "@/lib/editor/image-upload";
import {
	caretInCanonical,
	caretOffsetIn,
	sentinelsFor,
} from "@/lib/editor/markdown-caret";
import { scrollerOf } from "@/lib/editor/scroller";
import { TextSnapshot } from "@/lib/editor/text-snapshot";
import { glideCaretToCentre } from "@/lib/editor/typewriter-glide";
import { HISTORY_REDO_EVENT, HISTORY_UNDO_EVENT } from "@/lib/events";
import { normalizeMarkdown } from "@/lib/markdown";
import { flagPlaceIn } from "@/lib/markdown/flag-place";
import { markdownFromHtml } from "@/lib/markdown/from-html";
import { readTree } from "@/lib/markdown/parse";
import { rangeFinder } from "@/lib/markdown/same-range";
import {
	clampOffset,
	exportCaretFromCm,
	importCaretToCm,
} from "@/lib/modes/caret";
import type { CaretPosition, VimSubMode } from "@/lib/modes/types";
import { sectionAtOffset } from "@/lib/outline/section";
import {
	type CommentHighlight,
	commentHighlightExtension,
	setCommentHighlights,
} from "@/lib/review/comment-decorations-cm";
import { dispatchOpenComment } from "@/lib/review/summon";
import { askLink } from "@/lib/ui/ask";
import { marksIn } from "@/lib/writing/locate";
import type { WritingMark } from "@/lib/writing/marks";
import {
	currentMetaphor,
	setLabMarks,
	setWritingMarks,
	writingMarksExtension,
} from "@/lib/writing/writing-decorations-cm";
import { checksExtension, codeMirrorChecks } from "./checks";
import { codeMirrorFlagEditing, flagHighlight } from "./flags";
import { keepCharactersWholeInVim } from "./vim-characters";

export type CodeMirrorEditorHandle = EditorHandle & {
	setVimEnabled: (enabled: boolean) => void;
	getCmView: () => EditorView | null;
	/** Push display-only comment highlights (canonical Markdown offsets; plan 010 Phase B). */
	setCommentHighlights: (highlights: CommentHighlight[]) => void;
	setWritingMarks: (marks: WritingMark[]) => void;
	setLabMarks: (marks: WritingMark[]) => void;
	/** Open the find/replace panel (focuses the editor first). */
	openSearch: () => void;
};

type CodeMirrorEditorProps = {
	localText?: string;
	vimEnabled: boolean;
	onChange?: (change?: EditorChange) => void;
	onVimModeChange?: (mode: VimSubMode) => void;
	className?: string;
	bridgeSession?: BridgeSession | null;
	/** Native browser spellcheck. CM force-sets false, so we override explicitly. */
	spellcheck?: boolean;
	lang?: string;
	/** Smart paste — convert pasted rich HTML into canonical Markdown (plan 007). */
	smartPaste?: boolean;
	/** Typewriter scrolling — keep the caret line vertically centered (plan 003). */
	typewriter?: boolean;
	/** Focus dimming — fade everything but the active sentence/paragraph. */
	focusDim?: boolean;
	/** Granularity of the focus-dim highlight. */
	focusDimScope?: FocusScope;
	/** Focus blur — every line but the caret's blurred by distance. */
	focusBlur?: boolean;
	/** Upload a pasted/dropped image and resolve to a servable URL + alt (plan 008). */
	onUploadImage?: (file: File | Blob) => Promise<{ url: string; alt: string }>;
	/** Show the text, but take no change except Recto's own (ADR-44). */
	readOnly?: boolean;
};

const SEARCH_PHRASES = EditorState.phrases.of({
	next: "Next",
	previous: "Previous",
	all: "Select all",
	"match case": "Match case",
	regexp: "Regular expression",
	"by word": "Whole word",
	replace: "Replace",
	"replace all": "Replace all",
	close: "Close find and replace",
});

function spellcheckAttrs(enabled: boolean, lang?: string): Extension {
	return EditorView.contentAttributes.of({
		spellcheck: String(enabled),
		...(lang ? { lang } : {}),
		"aria-label": "Document text",
		tabindex: "0",
	});
}

/** Takes no change except the ones Recto makes itself (ADR-44). */
function readOnlyWhen(isReadOnly: boolean): Extension {
	if (!isReadOnly) return [];
	return [
		EditorState.readOnly.of(true),
		EditorView.editable.of(false),
		EditorState.changeFilter.of((tr) => Boolean(tr.annotation(bridgeOrigin))),
	];
}

/** Decoration marking the active sentence/paragraph so CSS can keep it bright. */
const focusActiveMark = Decoration.mark({ class: "recto-focus-active" });

/**
 * Build the focus-mode extension for CodeMirror: a dim-decoration ViewPlugin
 * (recomputes the active range on doc/selection change) plus a typewriter
 * ViewPlugin (centers the caret on caret moves, suppressed during a non-empty
 * selection per the iA caveat). When `focusDim` is on the content gets the
 * `recto-focus-dim` class so the container dims and only the active mark stays
 * primary.
 */
function buildFocusExtension(
	typewriter: boolean,
	focusDim: boolean,
	scope: FocusScope,
	focusBlur = false,
): Extension {
	const computeDeco = (view: EditorView): DecorationSet => {
		if (focusBlur) return focusBlurLines(view);
		if (!focusDim) return Decoration.none;
		const range = activeFocusRange(
			view.state.doc.toString(),
			view.state.selection.main.head,
			scope,
		);
		if (!range || range.to <= range.from) return Decoration.none;
		return Decoration.set([focusActiveMark.range(range.from, range.to)]);
	};

	const dimPlugin = ViewPlugin.fromClass(
		class {
			deco: DecorationSet;
			constructor(view: EditorView) {
				this.deco = computeDeco(view);
			}
			update(u: ViewUpdate) {
				if (u.docChanged || u.selectionSet) {
					this.deco = computeDeco(u.view);
				}
			}
		},
		{ decorations: (v) => v.deco },
	);

	const typewriterPlugin = ViewPlugin.fromClass(
		class {
			update(u: ViewUpdate) {
				if (!typewriter) return;
				if (!(u.docChanged || u.selectionSet)) return;
				const sel = u.view.state.selection.main;
				// iA caveat: never recenter while a selection is being made/extended.
				if (!sel.empty) return;
				// Measuring inside update() throws ("calls get during an update") —
				// defer to the next frame.
				requestAnimationFrame(() => glideToCaret(u.view));
			}
		},
	);

	const containerClass = EditorView.editorAttributes.of({
		// Blur takes the place of dimming while both are on.
		class: focusBlur ? "recto-focus-blur" : focusDim ? "recto-focus-dim" : "",
	});

	return [dimPlugin, typewriterPlugin, containerClass];
}

/**
 * Focus blur for the source lenses: the caret's line sharp and highlighted, the
 * lines around it blurred by distance (blank lines don't count). Lines past the
 * ramp carry nothing; `.recto-focus-blur` blurs them to the maximum in CSS.
 */
function focusBlurLines(view: EditorView): DecorationSet {
	const doc = view.state.doc;
	const activeLine = doc.lineAt(view.state.selection.main.head).number;
	const isBlank = (index: number) => doc.line(index + 1).text.trim() === "";
	return Decoration.set(
		blocksInRamp(doc.lines, activeLine - 1, isBlank).map(
			({ index, distance }) =>
				Decoration.line(
					distance === 0
						? {
								class: "recto-blur-active",
								attributes: { style: focusBlurStyle(0) },
							}
						: { attributes: { style: focusBlurStyle(distance) } },
				).range(doc.line(index + 1).from),
		),
	);
}

type Range = { from: number; to: number };

function offsetInCanonical(
	text: string,
	offset: number,
	canonical: string,
): number | null {
	const [sentinel] = sentinelsFor(text) ?? [];
	if (!sentinel) return null;
	const marked = text.slice(0, offset) + sentinel + text.slice(offset);
	return caretOffsetIn(normalizeMarkdown(marked), sentinel, canonical);
}

function rangeInSource(
	view: EditorView,
	markdown: string,
	range: Range,
): Range {
	const text = view.state.doc.toString();
	const placeOf = (offset: number) =>
		clampOffset(
			offsetInCanonical(markdown, offset, text) ?? offset,
			text.length,
		);
	const found = rangeFinder(markdown, text)(range, true);
	return found && found.to <= text.length
		? found
		: { from: placeOf(range.from), to: placeOf(range.to) };
}

/** Glide the editor's scroller so the caret line sits in the middle. */
function glideToCaret(view: EditorView): void {
	const coords = view.coordsAtPos(view.state.selection.main.head);
	const scroller = scrollerOf(view.scrollDOM);
	if (!coords || !scroller) return;
	glideCaretToCentre(scroller, coords.top, coords.bottom);
}

function mapVimMode(mode: string): VimSubMode {
	if (mode === "insert") return "insert";
	if (mode.startsWith("visual")) return "visual";
	return "normal";
}

// Strip any existing leading block marker so block formats toggle/replace cleanly.
const HEADING_PREFIX = /^((?:\s|>|[-*+]\s|\d+\.\s)*)#{1,6}(?:\s+|$)/;
const BLOCK_PREFIX = /^(\s*)(#{1,6} +|> +|[-*+] +|\d+\. +)?/;

function countRunBefore(
	doc: EditorView["state"]["doc"],
	pos: number,
	ch: string,
): number {
	let count = 0;
	let at = pos;
	while (at > 0 && doc.sliceString(at - 1, at) === ch) {
		count++;
		at--;
	}
	return count;
}

function countRunAfter(
	doc: EditorView["state"]["doc"],
	pos: number,
	ch: string,
): number {
	let count = 0;
	let at = pos;
	while (at < doc.length && doc.sliceString(at, at + 1) === ch) {
		count++;
		at++;
	}
	return count;
}

function countLeadingChar(text: string, ch: string): number {
	let count = 0;
	while (count < text.length && text[count] === ch) count++;
	return count;
}

function countTrailingChar(text: string, ch: string): number {
	let count = 0;
	while (count < text.length && text[text.length - 1 - count] === ch) count++;
	return count;
}

function isEscapedAt(text: string, index: number): boolean {
	let slashes = 0;
	for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) slashes++;
	return slashes % 2 === 1;
}

function hasUnmatchedClosingDelimiter(
	interior: string,
	candidate: string,
): boolean {
	if (
		candidate === "*" ||
		candidate === "_" ||
		candidate === "**" ||
		candidate === "__"
	) {
		const ch = candidate[0] ?? "";
		const isDouble = candidate.length === 2;
		let depth = 0;
		for (let i = 0; i < interior.length; ) {
			if (interior[i] !== ch || isEscapedAt(interior, i)) {
				i++;
				continue;
			}
			let end = i + 1;
			while (end < interior.length && interior[end] === ch) end++;
			const run = end - i;
			if (isDouble ? run >= 2 : run % 2 === 1) {
				const prev = i > 0 ? (interior[i - 1] ?? "") : "";
				const next = end < interior.length ? (interior[end] ?? "") : "";
				const prevNonSpace = prev !== "" && !/\s/.test(prev);
				const nextNonSpace = next !== "" && !/\s/.test(next);
				const prevWord = /[\p{L}\p{N}]/u.test(prev);
				const nextWord = /[\p{L}\p{N}]/u.test(next);
				const canClose =
					ch === "_"
						? prevNonSpace && (!nextNonSpace || !(prevWord && nextWord))
						: prevNonSpace;
				const canOpen =
					ch === "_"
						? nextNonSpace && (!prevNonSpace || !(prevWord && nextWord))
						: nextNonSpace;
				if (canClose && (!canOpen || depth === 0)) {
					if (depth === 0) return true;
					depth--;
				} else if (canOpen) {
					depth++;
				}
			}
			i = end;
		}
		return false;
	}
	return interior.includes(candidate);
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

function isIntrawordRun(
	doc: EditorView["state"]["doc"],
	runFrom: number,
	runTo: number,
): boolean {
	if (runFrom <= 0 || runTo >= doc.length) return false;
	return (
		WORD_CHAR.test(doc.sliceString(runFrom - 1, runFrom)) &&
		WORD_CHAR.test(doc.sliceString(runTo, runTo + 1))
	);
}

function stripStrikethroughPairs(text: string): string {
	const toStrip: number[] = [];
	let openAt: number | null = null;
	for (let i = 0; i < text.length; ) {
		if (
			text[i] === "\n" &&
			(text[i + 1] === "\n" || (text[i + 1] === "\r" && text[i + 2] === "\n"))
		) {
			openAt = null;
			i++;
			continue;
		}
		if (
			i < text.length - 1 &&
			text[i] === "~" &&
			text[i + 1] === "~" &&
			!isEscapedAt(text, i)
		) {
			let end = i + 2;
			while (end < text.length && text[end] === "~") end++;
			if (end - i === 2) {
				const prev = i > 0 ? (text[i - 1] ?? "") : "";
				const next = end < text.length ? (text[end] ?? "") : "";
				const canClose = prev !== "" && !/\s/.test(prev);
				const canOpen = next !== "" && !/\s/.test(next);
				if (openAt !== null && canClose) {
					toStrip.push(openAt, i);
					openAt = null;
				} else if (openAt === null && canOpen) {
					openAt = i;
				}
			}
			i = end;
			continue;
		}
		i++;
	}
	if (toStrip.length === 0) return text;
	toStrip.sort((a, b) => a - b);
	let out = "";
	let cursor = 0;
	for (const at of toStrip) {
		out += text.slice(cursor, at);
		cursor = at + 2;
	}
	out += text.slice(cursor);
	return out;
}

function wrapInline(
	view: EditorView,
	marker: string,
	alternates: readonly string[] = [],
): void {
	const { from, to } = view.state.selection.main;
	const doc = view.state.doc;
	const selected = view.state.sliceDoc(from, to);
	const markers = [marker, ...alternates];
	for (const candidate of markers) {
		const size = candidate.length;
		if (candidate === "*" || candidate === "_") {
			const lead = countLeadingChar(selected, candidate);
			const trail = countTrailingChar(selected, candidate);
			const before = countRunBefore(doc, from, candidate);
			const after = countRunAfter(doc, to, candidate);
			if (
				candidate === "_" &&
				((before + lead > 0 &&
					isIntrawordRun(doc, from - before, from + lead)) ||
					(after + trail > 0 && isIntrawordRun(doc, to - trail, to + after)))
			) {
				continue;
			}
			const totalLeft = before + lead;
			const totalRight = after + trail;
			const hasInnerContent = lead + trail < selected.length;
			const interior = hasInnerContent
				? selected.slice(lead, selected.length - trail)
				: "";
			if (totalLeft % 2 === 1 && totalRight % 2 === 1) {
				if (!hasUnmatchedClosingDelimiter(interior, candidate)) {
					if (
						lead >= 1 &&
						trail >= 1 &&
						hasInnerContent &&
						before % 2 === 0 &&
						after % 2 === 0
					) {
						const inner = selected.slice(1, -1);
						view.dispatch({
							changes: { from, to, insert: inner },
							selection: { anchor: from, head: from + inner.length },
						});
						view.focus();
						return;
					}
					if (before >= 1 && after >= 1) {
						view.dispatch({
							changes: [
								{ from: from - 1, to: from, insert: "" },
								{ from: to, to: to + 1, insert: "" },
							],
							selection: { anchor: from - 1, head: to - 1 },
						});
						view.focus();
						return;
					}
				}
			} else if (
				before % 2 === 1 &&
				after % 2 === 1 &&
				lead >= 1 &&
				trail >= 1 &&
				hasInnerContent &&
				hasUnmatchedClosingDelimiter(interior, candidate) &&
				!hasUnmatchedClosingDelimiter(selected, candidate)
			) {
				view.dispatch({
					changes: [
						{ from: from - 1, to: from, insert: "" },
						{ from: to, to: to + 1, insert: "" },
					],
					selection: { anchor: from - 1, head: to - 1 },
				});
				view.focus();
				return;
			} else if (
				before % 2 === 0 &&
				after % 2 === 0 &&
				lead >= 2 &&
				trail >= 2 &&
				lead % 2 === 0 &&
				trail % 2 === 0 &&
				hasInnerContent &&
				hasUnmatchedClosingDelimiter(interior, candidate) &&
				!hasUnmatchedClosingDelimiter(selected.slice(1, -1), candidate)
			) {
				const inner = selected.slice(1, -1);
				view.dispatch({
					changes: { from, to, insert: inner },
					selection: { anchor: from, head: from + inner.length },
				});
				view.focus();
				return;
			}
			continue;
		}
		if (
			selected.length >= size * 2 &&
			selected.startsWith(candidate) &&
			selected.endsWith(candidate)
		) {
			const inner = selected.slice(size, -size);
			if (
				!(
					candidate === "__" &&
					(isIntrawordRun(doc, from, from + size) ||
						isIntrawordRun(doc, to - size, to))
				) &&
				!hasUnmatchedClosingDelimiter(inner, candidate)
			) {
				view.dispatch({
					changes: { from, to, insert: inner },
					selection: { anchor: from, head: from + inner.length },
				});
				view.focus();
				return;
			}
		}
		if (
			from >= size &&
			to + size <= doc.length &&
			view.state.sliceDoc(from - size, from) === candidate &&
			view.state.sliceDoc(to, to + size) === candidate &&
			!(
				candidate === "__" &&
				(isIntrawordRun(doc, from - size, from) ||
					isIntrawordRun(doc, to, to + size))
			) &&
			!hasUnmatchedClosingDelimiter(selected, candidate)
		) {
			view.dispatch({
				changes: [
					{ from: from - size, to: from, insert: "" },
					{ from: to, to: to + size, insert: "" },
				],
				selection: { anchor: from - size, head: to - size },
			});
			view.focus();
			return;
		}
	}
	const body = marker === "~~" ? stripStrikethroughPairs(selected) : selected;
	view.dispatch({
		changes: { from, to, insert: `${marker}${body}${marker}` },
		selection: body
			? {
					anchor: from + marker.length,
					head: from + marker.length + body.length,
				}
			: { anchor: from + marker.length },
	});
	view.focus();
}

/** Apply (or toggle off) a leading line marker across the selected lines. */
function setLinePrefix(view: EditorView, prefix: string | null): void {
	const { state } = view;
	const { from, to } = state.selection.main;
	const startLine = state.doc.lineAt(from).number;
	const endLine = state.doc.lineAt(to).number;
	const changes: { from: number; to: number; insert: string }[] = [];
	let ordinal = 1;
	for (let n = startLine; n <= endLine; n++) {
		const line = state.doc.line(n);
		const indent = /^\s*/.exec(line.text)?.[0] ?? "";
		const stripped = line.text.replace(BLOCK_PREFIX, "$1");
		let insert: string;
		if (prefix === null) {
			insert = line.text.replace(HEADING_PREFIX, "$1");
		} else {
			const marker = prefix === "1. " ? `${ordinal}. ` : prefix;
			// Toggle: if the line already starts with exactly this marker, remove it.
			insert =
				line.text.slice(indent.length).startsWith(marker.trimStart()) &&
				prefix !== "1. "
					? stripped
					: indent + marker + stripped.slice(indent.length);
		}
		changes.push({ from: line.from, to: line.to, insert });
		ordinal += 1;
	}
	view.dispatch({ changes });
	view.focus();
}

/** Apply a formatting command to a CodeMirror source surface via Markdown text. */
function applyCmFormat(
	view: EditorView,
	command: FormatCommand,
	opts?: { href?: string },
): void {
	switch (command) {
		case "bold":
			wrapInline(view, "**", ["__"]);
			return;
		case "italic":
			wrapInline(view, "*", ["_"]);
			return;
		case "strike":
			wrapInline(view, "~~");
			return;
		case "code":
			wrapInline(view, "`");
			return;
		case "link": {
			if (opts?.href === undefined) {
				void askLink().then((href) => {
					if (href) applyCmFormat(view, "link", { href });
					else view.focus();
				});
				return;
			}
			const { href } = opts;
			const { from, to } = view.state.selection.main;
			const text = view.state.sliceDoc(from, to) || "text";
			view.dispatch({
				changes: { from, to, insert: `[${text}](${href})` },
				selection: { anchor: from + 1, head: from + 1 + text.length },
			});
			view.focus();
			return;
		}
		case "h1":
			setLinePrefix(view, "# ");
			return;
		case "h2":
			setLinePrefix(view, "## ");
			return;
		case "h3":
			setLinePrefix(view, "### ");
			return;
		case "paragraph":
			setLinePrefix(view, null);
			return;
		case "quote":
			setLinePrefix(view, "> ");
			return;
		case "bulletList":
			setLinePrefix(view, "- ");
			return;
		case "orderedList":
			setLinePrefix(view, "1. ");
			return;
		case "codeBlock": {
			const { from, to } = view.state.selection.main;
			const selected = view.state.sliceDoc(from, to);
			view.dispatch({
				changes: { from, to, insert: `\`\`\`\n${selected}\n\`\`\`` },
				selection: { anchor: from + 4 },
			});
			view.focus();
			return;
		}
	}
}

function runFormatShortcut(view: EditorView, command: FormatCommand): boolean {
	if (view.state.readOnly) return false;
	applyCmFormat(view, command);
	return true;
}

const FORMAT_KEYMAP = keymap.of([
	{ key: "Mod-b", run: (v) => runFormatShortcut(v, "bold") },
	{ key: "Mod-i", run: (v) => runFormatShortcut(v, "italic") },
	{ key: "Mod-e", run: (v) => runFormatShortcut(v, "code") },
	{ key: "Mod-Alt-x", run: (v) => runFormatShortcut(v, "strike") },
	{ key: "Mod-Alt-0", run: (v) => runFormatShortcut(v, "paragraph") },
	{ key: "Mod-Alt-1", run: (v) => runFormatShortcut(v, "h1") },
	{ key: "Mod-Alt-2", run: (v) => runFormatShortcut(v, "h2") },
	{ key: "Mod-Alt-3", run: (v) => runFormatShortcut(v, "h3") },
	{ key: "Mod-Shift-b", run: (v) => runFormatShortcut(v, "quote") },
	{ key: "Mod-Alt-8", run: (v) => runFormatShortcut(v, "bulletList") },
	{ key: "Mod-Alt-7", run: (v) => runFormatShortcut(v, "orderedList") },
]);

/**
 * Upload an image, then insert a canonical `![alt](url)` reference at `pos`,
 * which moves with the text while the upload runs. The caret and the focus stay
 * where the writer has them. `uploadImage` already toasts + rethrows on failure,
 * so a failed upload silently leaves the doc untouched.
 */
function insertUploadedImage(
	viewRef: { current: EditorView | null },
	places: HeldPlaces,
	uploader: (file: File | Blob) => Promise<{ url: string; alt: string }>,
	file: File | Blob,
	pos: number,
): void {
	const place = places.hold(pos);
	void uploader(file)
		.then(({ url, alt }) => {
			const at = places.find(place);
			const view = viewRef.current;
			if (!view) return;
			if (at === null || view.state.readOnly) {
				tellImagePlaceIsGone();
				return;
			}
			const changes = view.state.changes({
				from: at,
				insert: `![${alt}](${url})`,
			});
			view.dispatch({
				changes,
				selection: view.state.selection.map(changes, 1),
				userEvent: IMAGE_PASTE,
			});
		})
		.catch(() => {
			// uploadImage already surfaced a toast; nothing to insert.
		})
		.finally(place.release);
}

const IMAGE_PASTE = "input.paste.image";

type VimApi = {
	defineAction: (name: string, fn: () => void) => void;
	mapCommand: (
		keys: string,
		type: string,
		name: string,
		args: object,
		extra: object,
	) => void;
};

keepCharactersWholeInVim();

// Route Vim's normal-mode u / Ctrl-r to the model-level undo tree (blueprint 07
// §6, phase-4 E3) instead of CM6's linear history. Done once, globally.
let vimHistoryRemapped = false;
function ensureVimHistoryRemap(): void {
	if (vimHistoryRemapped || typeof window === "undefined") return;
	vimHistoryRemapped = true;
	try {
		const api = Vim as unknown as VimApi;
		api.defineAction("rectoHistoryUndo", () => {
			window.dispatchEvent(new CustomEvent(HISTORY_UNDO_EVENT));
		});
		api.defineAction("rectoHistoryRedo", () => {
			window.dispatchEvent(new CustomEvent(HISTORY_REDO_EVENT));
		});
		api.mapCommand(
			"u",
			"action",
			"rectoHistoryUndo",
			{},
			{ context: "normal" },
		);
		api.mapCommand(
			"<C-r>",
			"action",
			"rectoHistoryRedo",
			{},
			{ context: "normal" },
		);
	} catch {
		// Vim API shape changed — degrade silently (undo via Mod-z still works).
	}
}

export const CodeMirrorEditor = forwardRef<
	CodeMirrorEditorHandle,
	CodeMirrorEditorProps
>(function CodeMirrorEditor(
	{
		localText,
		vimEnabled,
		onChange,
		onVimModeChange,
		className,
		bridgeSession,
		spellcheck = true,
		lang,
		smartPaste = true,
		typewriter = false,
		focusDim = false,
		focusDimScope = "sentence",
		focusBlur = false,
		onUploadImage,
		readOnly = false,
	},
	ref,
) {
	const containerRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const placesRef = useRef(new HeldPlaces());
	const local = useRef(localText !== undefined);
	const heldTextRef = useRef<Text | string | undefined>(localText);
	const snapshotRef = useRef<{ doc: Text; text: TextSnapshot } | null>(null);
	const onChangeRef = useRef(onChange);
	const onUploadImageRef = useRef(onUploadImage);
	onUploadImageRef.current = onUploadImage;
	const onVimModeChangeRef = useRef(onVimModeChange);
	const bridgeSessionRef = useRef(bridgeSession);
	const programmaticRef = useRef(false);
	const isEditedRef = useRef(false);
	const vimCompartmentRef = useRef(new Compartment());
	const spellcheckCompartmentRef = useRef(new Compartment());
	const focusCompartmentRef = useRef(new Compartment());
	const readOnlyCompartmentRef = useRef(new Compartment());
	const readOnlyRef = useRef(readOnly);
	readOnlyRef.current = readOnly;
	const vimEnabledRef = useRef(vimEnabled);
	vimEnabledRef.current = vimEnabled;
	const spellcheckRef = useRef(spellcheck);
	spellcheckRef.current = spellcheck;
	const langRef = useRef(lang);
	langRef.current = lang;
	const smartPasteRef = useRef(smartPaste);
	smartPasteRef.current = smartPaste;
	const typewriterRef = useRef(typewriter);
	typewriterRef.current = typewriter;
	const focusDimRef = useRef(focusDim);
	focusDimRef.current = focusDim;
	const focusScopeRef = useRef<FocusScope>(focusDimScope);
	focusScopeRef.current = focusDimScope;
	const focusBlurRef = useRef(focusBlur);
	focusBlurRef.current = focusBlur;

	onChangeRef.current = onChange;
	onVimModeChangeRef.current = onVimModeChange;
	bridgeSessionRef.current = bridgeSession;

	useEffect(() => {
		if (!containerRef.current || viewRef.current) return;

		if (!local.current) ensureVimHistoryRemap();
		const vimExt = vimCompartmentRef.current.of(
			vimEnabledRef.current ? vim() : [],
		);

		const updateListener = EditorView.updateListener.of((update) => {
			if (!update.docChanged) return;
			placesRef.current.move((at, side) =>
				update.changes.mapPos(at, side, MapMode.TrackDel),
			);
			const programmatic = update.transactions.some((tr) =>
				tr.annotation(bridgeOrigin),
			);
			if (programmatic || programmaticRef.current) return;
			isEditedRef.current = true;
			try {
				bridgeSessionRef.current?.handleRawUpdate(
					update.state.doc.toString(),
					false,
				);
			} finally {
				const structural = update.transactions.some((tr) =>
					tr.isUserEvent(IMAGE_PASTE),
				);
				onChangeRef.current?.({ structural });
			}
		});

		const extensions: Extension[] = [
			vimExt,
			spellcheckCompartmentRef.current.of(
				spellcheckAttrs(spellcheckRef.current, langRef.current),
			),
			focusCompartmentRef.current.of(
				buildFocusExtension(
					typewriterRef.current,
					focusDimRef.current,
					focusScopeRef.current,
					focusBlurRef.current,
				),
			),
			readOnlyCompartmentRef.current.of(readOnlyWhen(readOnlyRef.current)),
			drawSelection(),
			markdown(),
			flagHighlight(),
			// Image paste/drop → Convex storage (plan 008), then smart paste: route
			// rich clipboard HTML through the canonical HTML→Markdown converter so a
			// paste from Word/Docs/web lands as clean canonical Markdown. Image items
			// are handled BEFORE the text/html branch. Off (or no image/html) falls
			// through to CM's default text/plain paste — that IS the "paste as plain"
			// branch.
			EditorView.domEventHandlers({
				paste(event, view) {
					const data = event.clipboardData;
					if (!data || view.state.readOnly) return false; // let CM handle it
					// Image branch: an image item in the clipboard uploads + inserts a
					// canonical `![alt](url)` reference. Runs before the text/html path.
					const uploader = onUploadImageRef.current;
					const imageFile = [...data.items]
						.find((i) => i.type.startsWith("image/"))
						?.getAsFile();
					if (imageFile && uploader) {
						event.preventDefault();
						insertUploadedImage(
							viewRef,
							placesRef.current,
							uploader,
							imageFile,
							view.state.selection.main.head,
						);
						return true;
					}
					const html = data.getData("text/html");
					if (!smartPasteRef.current || !html) return false;
					const md = markdownFromHtml(html);
					if (!md.trim()) return false;
					event.preventDefault();
					const { from, to } = view.state.selection.main;
					view.dispatch({
						changes: { from, to, insert: md },
						selection: { anchor: from + md.length },
					});
					return true;
				},
				drop(event, view) {
					const uploader = onUploadImageRef.current;
					const file = [...(event.dataTransfer?.files ?? [])].find((f) =>
						f.type.startsWith("image/"),
					);
					if (!file || !uploader || view.state.readOnly) return false;
					event.preventDefault();
					const pos =
						view.posAtCoords({ x: event.clientX, y: event.clientY }) ??
						view.state.selection.main.head;
					insertUploadedImage(viewRef, placesRef.current, uploader, file, pos);
					return true;
				},
				// Clicking a comment highlight opens that comment in the panel
				// (editor→panel, the reverse of jumpToComment). Comment marks render
				// with a [data-comment-id] attribute, so we resolve the nearest such
				// ancestor of the click target and dispatch a window event. Returning
				// false lets CM place the caret / select normally — a non-highlight
				// click resolves nothing and is a plain no-op.
				mousedown(event) {
					const target = event.target as HTMLElement | null;
					const el = target?.closest?.("[data-comment-id]");
					const commentId = el?.getAttribute("data-comment-id");
					if (commentId) dispatchOpenComment(commentId);
					return false;
				},
			}),
			checksExtension(),
			commentHighlightExtension(),
			writingMarksExtension(),
			search({ top: true }),
			SEARCH_PHRASES,
			// AFTER vimExt so vim's keymap wins in normal mode (its `/` search keeps
			// working); the search keymap only binds panel chords (Mod-F, Enter, etc.).
			keymap.of(searchKeymap),
			FORMAT_KEYMAP,
			local.current ? [history(), keymap.of(historyKeymap)] : [],
			keymap.of(standardKeymap),
			updateListener,
			EditorView.lineWrapping,
			EditorState.tabSize.of(2),
		];

		const view = new EditorView({
			state: EditorState.create({ doc: heldTextRef.current, extensions }),
			parent: containerRef.current,
		});
		viewRef.current = view;

		const vimHandler = (event: { mode: string }) => {
			onVimModeChangeRef.current?.(mapVimMode(event.mode));
		};
		const cm = getCM(view);
		cm?.on("vim-mode-change", vimHandler);

		return () => {
			cm?.off("vim-mode-change", vimHandler);
			heldTextRef.current = view.state.doc;
			placesRef.current.releaseAll();
			view.destroy();
			viewRef.current = null;
		};
	}, []);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		view.dispatch({
			effects: vimCompartmentRef.current.reconfigure(vimEnabled ? vim() : []),
		});
		if (vimEnabled) {
			onVimModeChangeRef.current?.("normal");
		}
	}, [vimEnabled]);

	useEffect(() => {
		viewRef.current?.dispatch({
			effects: readOnlyCompartmentRef.current.reconfigure(
				readOnlyWhen(readOnly),
			),
		});
	}, [readOnly]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		view.dispatch({
			effects: spellcheckCompartmentRef.current.reconfigure(
				spellcheckAttrs(spellcheck, lang),
			),
		});
	}, [spellcheck, lang]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		view.dispatch({
			effects: focusCompartmentRef.current.reconfigure(
				buildFocusExtension(typewriter, focusDim, focusDimScope, focusBlur),
			),
		});
		// Reconfiguring rebuilds the plugins but doesn't re-fire their update(); when
		// typewriter is freshly on, center the current caret right away.
		if (typewriter && view.state.selection.main.empty) {
			requestAnimationFrame(() => glideToCaret(view));
		}
	}, [typewriter, focusDim, focusDimScope, focusBlur]);

	const takeSnapshot = (): TextSnapshot => {
		const doc = viewRef.current?.state.doc;
		if (!doc) return new TextSnapshot("");
		if (snapshotRef.current?.doc !== doc) {
			snapshotRef.current = {
				doc,
				text: new TextSnapshot(doc.toString(), normalizeMarkdown),
			};
		}
		return snapshotRef.current.text;
	};

	const placedInSource = <Placed extends Range>(
		ranges: readonly Placed[],
	): Placed[] => {
		const snapshot = takeSnapshot();
		if (ranges.length === 0) return [];
		const find = rangeFinder(snapshot.toCanonical(), snapshot.typed);
		return ranges.flatMap((range) => {
			const place = find(range, true);
			return place ? [{ ...range, ...place }] : [];
		});
	};

	const minimalTextRange = (
		current: string,
		next: string,
	): { from: number; to: number; insert: string } => {
		const limit = Math.min(current.length, next.length);
		let prefix = 0;
		while (
			prefix < limit &&
			current.charCodeAt(prefix) === next.charCodeAt(prefix)
		) {
			prefix++;
		}
		if (
			prefix > 0 &&
			current.charCodeAt(prefix - 1) >= 0xd800 &&
			current.charCodeAt(prefix - 1) <= 0xdbff
		) {
			prefix--;
		}
		const remaining = limit - prefix;
		let suffix = 0;
		while (
			suffix < remaining &&
			current.charCodeAt(current.length - 1 - suffix) ===
				next.charCodeAt(next.length - 1 - suffix)
		) {
			suffix++;
		}
		if (
			suffix > 0 &&
			current.charCodeAt(current.length - suffix) >= 0xdc00 &&
			current.charCodeAt(current.length - suffix) <= 0xdfff
		) {
			suffix--;
		}
		return {
			from: prefix,
			to: current.length - suffix,
			insert: next.slice(prefix, next.length - suffix),
		};
	};

	useImperativeHandle(ref, () => ({
		seed(markdownText: string, opts?: { programmatic?: boolean }) {
			const view = viewRef.current;
			if (!view) return;
			bridgeSessionRef.current?.setMarkdown(markdownText);
			isEditedRef.current = false;
			const normalized = normalizeMarkdown(markdownText);
			if (normalized !== markdownText) {
				readTree(normalized);
				normalizeMarkdown(normalized);
			}
			const current = view.state.doc.toString();
			if (current === normalized) {
				snapshotRef.current = {
					doc: view.state.doc,
					text: new TextSnapshot(normalized),
				};
				return;
			}

			placesRef.current.releaseAll();
			programmaticRef.current = true;
			view.dispatch({
				changes: minimalTextRange(current, normalized),
				annotations: opts?.programmatic
					? [bridgeOrigin.of(1), Transaction.addToHistory.of(false)]
					: [bridgeOrigin.of(1)],
			});
			snapshotRef.current = {
				doc: view.state.doc,
				text: new TextSnapshot(normalized),
			};
			programmaticRef.current = false;
		},
		takeChanges(this: EditorHandle, markdownText: string) {
			const view = viewRef.current;
			if (!view) return;
			const { doc } = view.state;
			const before = takeSnapshot().toCanonical();
			const typed = doc.toString();
			if (typed.trim() === "") {
				this.seed(markdownText, { programmatic: true });
				return;
			}
			const ended = typed.endsWith("\n") ? typed : `${typed}\n`;
			const edits = carryEdits(ended, before, markdownText);
			const carried = applyEdits(ended, edits);
			if (
				/\s&#x20;|&#x20;[^\S\n]/.test(carried) ||
				normalizeMarkdown(carried) !== markdownText
			) {
				const caret = this.getMarkdownCaret?.() ?? before.length;
				this.seed(markdownText, { programmatic: true });
				this.importMarkdownCaret?.(
					markdownText,
					carryOffset(before, markdownText, caret),
				);
				return;
			}
			bridgeSessionRef.current?.setMarkdown(markdownText);
			isEditedRef.current = false;
			const changes = ChangeSet.of(
				{ from: doc.length, insert: ended.slice(typed.length) },
				doc.length,
			).compose(ChangeSet.of(edits, ended.length));
			if (!changes.empty) {
				view.dispatch({
					changes,
					annotations: [bridgeOrigin.of(1), Transaction.addToHistory.of(false)],
				});
			}
			const nextTyped = view.state.doc.toString();
			const nextSnapshot =
				nextTyped === markdownText
					? new TextSnapshot(markdownText)
					: new TextSnapshot(nextTyped, () => markdownText);
			nextSnapshot.toCanonical();
			snapshotRef.current = {
				doc: view.state.doc,
				text: nextSnapshot,
			};
		},
		getCanonicalMarkdown() {
			return takeSnapshot().toCanonical();
		},
		getTextSnapshot: takeSnapshot,
		isEdited: () => isEditedRef.current,
		exportCaret() {
			const view = viewRef.current;
			if (!view) return { offset: 0, anchor: 0, head: 0 };
			const { anchor, head } = view.state.selection.main;
			return exportCaretFromCm(anchor, head);
		},
		getMarkdownCaret() {
			const view = viewRef.current;
			if (!view) return null;
			const snapshot = takeSnapshot();
			const { typed } = snapshot;
			const canonical = snapshot.toCanonical();
			const { head } = view.state.selection.main;
			return (
				caretInCanonical(typed, head, canonical) ??
				offsetInCanonical(typed, head, canonical) ??
				head
			);
		},
		getMarkdownSelection() {
			const view = viewRef.current;
			if (!view) return null;
			const { from, to } = view.state.selection.main;
			const snapshot = takeSnapshot();
			const { typed } = snapshot;
			if (from < to && !typed.slice(from, to).trim()) return null;
			return rangeFinder(typed, snapshot.toCanonical())({ from, to });
		},
		getCaretSectionMarkdown() {
			const view = viewRef.current;
			if (!view) return null;
			return (
				sectionAtOffset(
					view.state.doc.toString(),
					view.state.selection.main.head,
				) || null
			);
		},
		importMarkdownCaret(markdown: string, offset: number) {
			const view = viewRef.current;
			if (!view) return;
			const { from: anchor } = rangeInSource(view, markdown, {
				from: offset,
				to: offset,
			});
			view.dispatch({
				selection: { anchor },
				effects: EditorView.scrollIntoView(anchor, { y: "center" }),
			});
		},
		showRange(from: number, to: number) {
			const view = viewRef.current;
			if (!view) return;
			const range = rangeInSource(view, takeSnapshot().toCanonical(), {
				from,
				to,
			});
			view.dispatch({
				selection: { anchor: range.from, head: range.to },
				effects: EditorView.scrollIntoView(range.to, { y: "center" }),
				annotations: [bridgeOrigin.of(1), Transaction.addToHistory.of(false)],
			});
		},
		importCaret(caret: CaretPosition) {
			const view = viewRef.current;
			if (!view) return;
			const { anchor, head } = importCaretToCm(view.state.doc.length, caret);
			view.dispatch({
				selection: { anchor, head },
				annotations: [bridgeOrigin.of(1), Transaction.addToHistory.of(false)],
			});
		},
		isFocused() {
			return viewRef.current?.hasFocus ?? false;
		},
		getRootElement() {
			return containerRef.current;
		},
		focus() {
			// Focus only; Vim stays in normal mode (its expected entry state).
			viewRef.current?.focus();
		},
		runFormat(command: FormatCommand, opts?: { href?: string }) {
			const view = viewRef.current;
			if (!view) return;
			applyCmFormat(view, command, opts);
		},
		setVimEnabled(enabled: boolean) {
			const view = viewRef.current;
			if (!view) return;
			view.dispatch({
				effects: vimCompartmentRef.current.reconfigure(enabled ? vim() : []),
			});
		},
		getCmView() {
			return viewRef.current;
		},
		flags: codeMirrorFlagEditing(() => viewRef.current, placesRef.current),
		checks: codeMirrorChecks(() => viewRef.current),
		metaphor: {
			reveal() {
				const view = viewRef.current;
				const range = view && currentMetaphor(view.state);
				if (!range) return;
				view.dispatch({
					effects: EditorView.scrollIntoView(range.from, { y: "center" }),
				});
			},
			flagPlace(markdown, range, note) {
				const view = viewRef.current;
				return view && flagPlaceIn(takeSnapshot().typed, markdown, range, note);
			},
		},
		setWritingMarks(marks: WritingMark[]) {
			const view = viewRef.current;
			if (!view) return;
			view.dispatch({ effects: setWritingMarks.of(placedInSource(marks)) });
		},
		setLabMarks(marks: WritingMark[]) {
			const view = viewRef.current;
			if (!view) return;
			const found = marks.filter(({ context }) => context);
			const cuts = marks.filter(({ context }) => !context);
			view.dispatch({
				effects: setLabMarks.of([
					...marksIn(takeSnapshot().typed, found),
					...placedInSource(cuts),
				]),
			});
		},
		setCommentHighlights(highlights: CommentHighlight[]) {
			const view = viewRef.current;
			if (!view) return;
			view.dispatch({
				effects: setCommentHighlights.of(placedInSource(highlights)),
			});
		},
		openSearch() {
			const view = viewRef.current;
			if (!view) return;
			view.focus();
			openSearchPanel(view);
		},
	}));

	return <div ref={containerRef} className={className} />;
});
