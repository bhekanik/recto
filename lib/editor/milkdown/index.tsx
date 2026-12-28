"use client";

import {
	defaultValueCtx,
	documentSerializerCtx,
	Editor,
	editorViewCtx,
	editorViewOptionsCtx,
	markdownSourceKey,
	parserCtx,
	preserveSourceCtx,
	remarkStringifyOptionsCtx,
	rootCtx,
	serializerCtx,
} from "@milkdown/core";
import { slashFactory } from "@milkdown/plugin-slash";
import { tooltipFactory } from "@milkdown/plugin-tooltip";
import {
	createCodeBlockCommand,
	toggleEmphasisCommand,
	toggleInlineCodeCommand,
	toggleLinkCommand,
	toggleStrongCommand,
	turnIntoTextCommand,
	wrapInBlockquoteCommand,
	wrapInBulletListCommand,
	wrapInHeadingCommand,
	wrapInOrderedListCommand,
} from "@milkdown/preset-commonmark";
import { toggleStrikethroughCommand } from "@milkdown/preset-gfm";
import { keymap } from "@milkdown/prose/keymap";
import type { Node as PMNode } from "@milkdown/prose/model";
import {
	Plugin,
	PluginKey,
	type EditorState as PMEditorState,
	Selection,
	TextSelection,
	type Transaction,
} from "@milkdown/prose/state";
import { dropPoint } from "@milkdown/prose/transform";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import { Milkdown, MilkdownProvider, useEditor } from "@milkdown/react";
import type { Parser } from "@milkdown/transformer";
import {
	$prose,
	$proseAsync,
	callCommand,
	getMarkdown,
	setMarkdown,
} from "@milkdown/utils";
import type { EditorView as PMEditorView } from "prosemirror-view";
import {
	forwardRef,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
} from "react";

import type { BridgeSession } from "@/lib/bridge/coordinator";

import { BRIDGE_META } from "@/lib/bridge/protocol";
import { applyEdits, carryEdits, carryOffset } from "@/lib/editor/carry-edits";
import { blocksInRamp, focusBlurStyle } from "@/lib/editor/focus-blur";
import { activeFocusRange, type FocusScope } from "@/lib/editor/focus-range";
import type { FormatCommand } from "@/lib/editor/format";
import type { EditorChange, EditorHandle } from "@/lib/editor/handle";
import { HeldPlaces } from "@/lib/editor/held-places";
import { isImageFile, tellImagePlaceIsGone } from "@/lib/editor/image-upload";
import {
	caretOffsetIn,
	rangeBetween,
	sentinelsFor,
} from "@/lib/editor/markdown-caret";
import { scrollerOf } from "@/lib/editor/scroller";
import { glideCaretToCentre } from "@/lib/editor/typewriter-glide";
import { whenIdle } from "@/lib/loading/when-idle";
import {
	CANONICAL_STRINGIFY,
	composeFrontmatter,
	type DocumentMeta,
	EMPTY_META,
	normalizeMarkdown,
	splitFrontmatter,
} from "@/lib/markdown";
import { markdownFromHtml } from "@/lib/markdown/from-html";
import { asideFromTrees, readTree } from "@/lib/markdown/parse";
import {
	isShownAs,
	rangeOfShown,
	withoutPadding,
} from "@/lib/markdown/same-range";
import {
	clampOffset,
	exportCaretFromCm,
	importCaretToCm,
} from "@/lib/modes/caret";
import type { CaretPosition } from "@/lib/modes/types";
import {
	type CommentMark,
	commentPlugin,
	setCommentMeta,
} from "@/lib/review/comment-decorations-pm";
import { askLink } from "@/lib/ui/ask";
import type { WritingMark } from "@/lib/writing/marks";
import * as applyChange from "./apply-change";
import { caretSectionRange } from "./caret-section";
import { checksPlugin, milkdownChecks } from "./checks";
import { canonicalCommonmark } from "./commonmark";
import { flagPlugin, milkdownFlagEditing } from "./flags";
import { canonicalGfm } from "./gfm";
import { keepSourceOfEditedDocuments } from "./kept-source";
import { withMarkedSelection } from "./marked-selection";
import {
	plainTextOf,
	sliceToInsert,
	trimSpacesAround,
	withoutUnsafeContent,
} from "./outside-content";
import {
	type Marked,
	type Passage,
	passageAround,
	placeInPassage,
} from "./passage";
import { replaceMarkdownSelection } from "./replace-selection";
import { SelectionToolbarView } from "./selection-toolbar-view";
import { SlashMenuView } from "./slash-menu-view";
import {
	currentMetaphor,
	labPluginKey,
	metaphorFlagPlace,
	setLabMeta,
	setWritingMeta,
	writingPlugin,
} from "./writing-plugin";

export type MilkdownEditorHandle = EditorHandle & {
	getPmView: () => PMEditorView | null;
	getParser: () => Parser | null;
	/** Update the title/subtitle frontmatter from the document header inputs. */
	setMeta: (meta: DocumentMeta) => void;
	showHeader: (meta: DocumentMeta, frontmatter: string) => void;
	reportLastEdit: () => void;
	/** Push display-only comment highlights (located by quote text; plan 010 Phase B). */
	setCommentHighlights: (marks: CommentMark[]) => void;
	setWritingMarks: (marks: WritingMark[]) => void;
	setLabMarks: (marks: WritingMark[]) => void;
};

type SeededDocument = {
	frontmatter: string;
	body: string;
	canonical: boolean;
};

function toDocument(
	seeded: SeededDocument,
	meta: DocumentMeta,
	body: string,
): string {
	const markdown = composeFrontmatter(meta, body, seeded.frontmatter);
	return seeded.canonical ? normalizeMarkdown(markdown) : markdown;
}

/** Whether `shown` is `markdown`, but for an empty paragraph the writer has the caret in. */
function isCarriedAs(
	shown: string,
	markdown: string,
	marked: string,
	sentinel: string,
): boolean {
	if (shown === markdown) return true;
	const [without, open] = ["", "<br />\n\n"].map((line) =>
		marked.replace(`\n\n${sentinel}\n\n`, `\n\n${line}`),
	);
	return without === markdown && open === shown;
}

const rectoSlash = slashFactory("RECTO_SLASH");
const rectoSelectionTooltip = tooltipFactory("RECTO_SELECTION");

const REPORT_DELAY_MS = 200;

function holdsObject(doc: PMNode, from: number, to: number): boolean {
	let isFound = false;
	doc.nodesBetween(from, to, ({ isLeaf, isText, type }) => {
		if (isLeaf && !isText && type.name !== "hardbreak") isFound = true;
	});
	return isFound;
}

type Shown = Pick<Passage, "state" | "markdown">;

function caretIn(
	{ state, markdown }: Shown,
	write: (doc: PMNode) => string,
): number | null {
	const [sentinel] = sentinelsFor(markdown) ?? [];
	if (!sentinel) return null;
	const { doc } = state.tr.insertText(sentinel, state.selection.head);
	return caretOffsetIn(write(doc), sentinel, markdown);
}

function selectionIn(
	{ state, markdown }: Shown,
	write: (doc: PMNode) => string,
): { from: number; to: number } | null {
	const sentinels = sentinelsFor(markdown);
	const marked = sentinels && withMarkedSelection(state, sentinels);
	if (!marked) return null;
	const found = rangeBetween(write(marked), sentinels, markdown);
	const { doc, selection } = state;
	const { from, to } = selection;
	const screen = {
		before: doc.textBetween(0, from),
		selected: doc.textBetween(from, to),
		after: doc.textBetween(to, doc.content.size),
	};
	const range = found && withoutPadding(markdown, found);
	if (range && isShownAs(markdown, range, screen.selected)) return range;
	return holdsObject(doc, from, to) ? null : rangeOfShown(markdown, screen);
}

function isOutsideContent(tr: Transaction): boolean {
	return ["paste", "drop"].includes(tr.getMeta("uiEvent"));
}

const focusPluginKey = new PluginKey("recto-focus");

/**
 * Active-range decoration for rich mode. ProseMirror positions are NOT plain-text
 * offsets, so we compute the range within the single textblock containing the
 * caret: the block's text feeds {@link activeFocusRange}, and the resulting
 * text-relative `[from, to)` maps back to document positions by adding the block
 * content's start position. This keeps sentence ranges accurate inside a block
 * (and paragraph scope = the whole block) without a fragile doc-wide text map.
 */
function activeRichRange(
	state: PMEditorState,
	scope: FocusScope,
): { from: number; to: number } | null {
	const { $head } = state.selection;
	// The textblock (paragraph/heading/etc.) the caret sits in; depth 0 = doc.
	const depth = $head.depth;
	if (depth === 0) return null;
	const block = $head.parent;
	if (!block.isTextblock) return null;
	const blockText = block.textContent;
	if (blockText.trim().length === 0) return null;
	// Content start position of the block (just inside its opening token).
	const blockContentStart = $head.start(depth);
	const caretInBlock = $head.parentOffset;
	// Within one textblock there are no blank lines, so paragraph scope = the whole
	// block; sentence scope segments the block text.
	const range = activeFocusRange(blockText, caretInBlock, scope);
	if (!range) return null;
	return {
		from: blockContentStart + range.from,
		to: blockContentStart + range.to,
	};
}

/**
 * Center the caret line in its scroll container (typewriter scrolling). Suppressed
 * by the caller when the selection is non-empty (the iA caveat — centering while
 * dragging a selection janks). Uses a DOM scroll, not a PM transaction.
 */
function centerCaret(view: PMEditorView): void {
	const head = view.state.selection.head;
	const scroller = scrollerOf(view.dom);
	if (!scroller) return;
	let coords: { top: number; bottom: number };
	try {
		coords = view.coordsAtPos(head);
	} catch {
		return;
	}
	glideCaretToCentre(scroller, coords.top, coords.bottom);
}

/** Containers whose children blur one by one, so a long list isn't one block. */
const BLUR_EXPANDED = new Set(["bullet_list", "ordered_list", "blockquote"]);

/**
 * Focus blur's decorations: the caret's block sharp and highlighted, its
 * neighbours blurred by distance. Blocks past the ramp carry nothing; the
 * `recto-focus-blur` container blurs them to the maximum in CSS.
 */
function focusBlurDecorations(state: PMEditorState): DecorationSet {
	const blocks: { from: number; to: number }[] = [];
	state.doc.forEach((node, offset) => {
		if (BLUR_EXPANDED.has(node.type.name) && node.childCount > 0) {
			node.forEach((child, childOffset) => {
				const from = offset + 1 + childOffset;
				blocks.push({ from, to: from + child.nodeSize });
			});
		} else {
			blocks.push({ from: offset, to: offset + node.nodeSize });
		}
	});
	const head = state.selection.head;
	let active = blocks.findIndex(
		(block) => head > block.from && head < block.to,
	);
	if (active < 0) active = blocks.findLastIndex((block) => block.from <= head);
	const decorations = blocksInRamp(blocks.length, active).flatMap(
		({ index, distance }) => {
			const block = blocks[index];
			if (!block) return [];
			return Decoration.node(
				block.from,
				block.to,
				distance === 0
					? { class: "recto-blur-active", style: focusBlurStyle(0) }
					: { style: focusBlurStyle(distance) },
			);
		},
	);
	return DecorationSet.create(state.doc, decorations);
}

/**
 * Upload an image, then insert a canonical inline `image` node (`![alt](src)`) at
 * `pos`. Mirrors the CodeMirror image path (plan 008): the place moves with the
 * text while the upload runs, and the focus stays where it is. `uploadImage`
 * already toasts + rethrows on failure, so a failed upload silently leaves the doc
 * untouched. The image insert is a normal user edit (no programmaticRef /
 * BRIDGE_META), reported like a paste.
 */
function insertUploadedImage(
	getView: () => PMEditorView | null,
	places: HeldPlaces,
	uploader: (file: File | Blob) => Promise<{ url: string; alt: string }>,
	file: File | Blob,
	pos: number,
	reportLastEdit: () => void,
): void {
	const place = places.hold(pos);
	void uploader(file)
		.then(({ url, alt }) => {
			const at = places.find(place);
			const view = getView();
			if (!view) return;
			const imageType = view.state.schema.nodes.image;
			if (!imageType) return;
			if (at === null || !view.editable) {
				tellImagePlaceIsGone();
				return;
			}
			const node = imageType.create({ src: url, alt });
			reportLastEdit();
			const { selection, tr } = view.state;
			tr.insert(at, node).setMeta("uiEvent", "paste");
			if (selection instanceof TextSelection && !selection.empty) {
				const { anchor, head } = selection;
				const side = anchor < head ? 1 : -1;
				tr.setSelection(
					TextSelection.create(
						tr.doc,
						tr.mapping.map(anchor, side),
						tr.mapping.map(head, -side),
					),
				);
			}
			view.dispatch(tr);
		})
		.catch(() => {
			// uploadImage already surfaced a toast; nothing to insert.
		})
		.finally(place.release);
}

type InnerProps = {
	onChange?: (change: EditorChange) => void;
	bridgeSession?: BridgeSession | null;
	onMeta?: (meta: DocumentMeta) => void;
	typewriter?: boolean;
	focusDim?: boolean;
	focusDimScope?: FocusScope;
	focusBlur?: boolean;
	/** Smart paste — convert pasted or dropped rich HTML into canonical Markdown (plan 007). */
	smartPaste?: boolean;
	/** Upload a pasted/dropped image and resolve to a servable URL + alt (plan 008). */
	onUploadImage?: (file: File | Blob) => Promise<{ url: string; alt: string }>;
	/** Show the text, but take no change except a seed (ADR-44). */
	readOnly?: boolean;
	localHistory?: boolean;
	onReady?: () => void;
};

const MilkdownEditorInner = forwardRef<MilkdownEditorHandle, InnerProps>(
	function MilkdownEditorInner(
		{
			onChange,
			bridgeSession,
			onMeta,
			typewriter = false,
			focusDim = false,
			focusDimScope = "sentence",
			focusBlur = false,
			smartPaste = true,
			onUploadImage,
			readOnly = false,
			localHistory = false,
			onReady,
		},
		ref,
	) {
		const editorRef = useRef<Editor | null>(null);
		const placesRef = useRef(new HeldPlaces());
		const rootRef = useRef<HTMLElement | null>(null);
		const onChangeRef = useRef(onChange);
		const onReadyRef = useRef(onReady);
		const hasSeededRef = useRef(false);
		const notifiedReadyRef = useRef(false);
		const bridgeSessionRef = useRef(bridgeSession);
		const programmaticRef = useRef(false);
		const unreportedEditRef = useRef<EditorChange | null>(null);
		const reportTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
		const cancelWarmCanonicalRef = useRef<(() => void) | null>(null);
		const parserRef = useRef<Parser | null>(null);
		const localHistoryRef = useRef(localHistory);
		const pendingCommentMarksRef = useRef<CommentMark[] | null>(null);
		const pendingWritingMarksRef = useRef<WritingMark[] | null>(null);
		const pendingLabMarksRef = useRef<WritingMark[] | null>(null);
		// Milkdown renders BODY only. The document it was seeded with is held here,
		// with the header fields, so the handle still speaks the whole document and
		// can answer for it before the editor exists.
		const metaRef = useRef<DocumentMeta>({ ...EMPTY_META });
		const seededRef = useRef<SeededDocument>({
			frontmatter: "",
			body: "",
			canonical: true,
		});
		const lastReadRef = useRef({
			seeded: seededRef.current,
			meta: metaRef.current,
			body: "",
			markdown: "",
		});
		const documentAroundRef = useRef((body: string): string => {
			const seeded = seededRef.current;
			const meta = metaRef.current;
			const last = lastReadRef.current;
			if (last.seeded === seeded && last.meta === meta && last.body === body)
				return last.markdown;
			const markdown = toDocument(seeded, meta, body);
			lastReadRef.current = { seeded, meta, body, markdown };
			return markdown;
		});
		const readBodyRef = useRef(
			(): string =>
				editorRef.current?.action(getMarkdown()) ?? seededRef.current.body,
		);
		const readDocumentRef = useRef((): string =>
			documentAroundRef.current(readBodyRef.current()),
		);
		const showSeedRef = useRef((programmatic: boolean): void => {
			const editor = editorRef.current;
			if (!editor) return;
			programmaticRef.current = programmatic;
			try {
				if (programmatic) {
					const oldBody = readBodyRef.current();
					if (
						applyChange.applyIncrementalBody(
							editor,
							oldBody,
							seededRef.current.body,
							{
								programmatic: true,
								preserveCaretBlock: false,
								canonical: false,
							},
						).mode !== "none"
					) {
						if (hasSeededRef.current && !notifiedReadyRef.current) {
							notifiedReadyRef.current = true;
							onReadyRef.current?.();
						}
						return;
					}
				}
				const shown = editor.action(
					setMarkdown(seededRef.current.body, {
						addToHistory: !programmatic,
						deferWhileComposing: false,
						ignoreAttrs: { heading: ["id"] },
					}),
				);
				if (!shown) throw new Error("Rich mode could not read this document.");
				if (hasSeededRef.current && !notifiedReadyRef.current) {
					notifiedReadyRef.current = true;
					onReadyRef.current?.();
				}
			} finally {
				programmaticRef.current = false;
			}
		});
		const markCaretRef = useRef((sentinel: string): string | null => {
			const editor = editorRef.current;
			if (!editor) return null;
			try {
				const { state } = editor.ctx.get(editorViewCtx);
				const marked = state.tr.insertText(sentinel, state.selection.head).doc;
				const sources = markdownSourceKey.getState(state);
				return toDocument(
					seededRef.current,
					metaRef.current,
					editor.ctx.get(documentSerializerCtx)(marked, sources),
				);
			} catch {
				return null;
			}
		});
		/** Show a body that holds the caret's mark, and put the caret in its place. */
		const showMarkedRef = useRef((body: string, sentinel: string): boolean => {
			const editor = editorRef.current;
			if (!editor) return false;
			const quiet = { addToHistory: false, deferWhileComposing: false };
			programmaticRef.current = true;
			try {
				if (!editor.action(setMarkdown(body, quiet))) return false;
			} finally {
				programmaticRef.current = false;
			}
			const view = editor.ctx.get(editorViewCtx);
			let at = -1;
			view.state.doc.descendants((node, pos) => {
				const index = node.text?.indexOf(sentinel) ?? -1;
				if (index >= 0) at = pos + index;
				return at < 0;
			});
			if (at < 0) return false;
			const tr = view.state.tr.delete(at, at + sentinel.length);
			view.dispatch(
				tr
					.setSelection(TextSelection.create(tr.doc, at))
					.setMeta(BRIDGE_META, true)
					.setMeta("addToHistory", false),
			);
			return true;
		});
		const onMetaRef = useRef(onMeta);
		// The focus plugin is long-lived; it reads current settings through refs so
		// toggling typewriter/dim never rebuilds the ProseMirror editor.
		const typewriterRef = useRef(typewriter);
		const focusDimRef = useRef(focusDim);
		const focusScopeRef = useRef<FocusScope>(focusDimScope);
		const focusBlurRef = useRef(focusBlur);
		// handlePaste reads the live setting via a ref so toggling smart-paste never
		// rebuilds the ProseMirror editor.
		const smartPasteRef = useRef(smartPaste);
		// handlePaste/handleDrop read the uploader via a ref so the long-lived
		// ProseMirror view never rebuilds when the (memoized) uploader changes.
		const onUploadImageRef = useRef(onUploadImage);
		const readOnlyRef = useRef(readOnly);
		// Resolve the live ProseMirror view on demand (async image upload may finish
		// after the handler returns); reads from editorRef so it survives the await.
		const getViewRef = useRef((): PMEditorView | null => {
			const editor = editorRef.current;
			if (!editor) return null;
			try {
				return editor.ctx.get(editorViewCtx);
			} catch {
				return null;
			}
		});

		onChangeRef.current = onChange;
		onReadyRef.current = onReady;
		bridgeSessionRef.current = bridgeSession;
		onMetaRef.current = onMeta;
		typewriterRef.current = typewriter;
		focusDimRef.current = focusDim;
		focusScopeRef.current = focusDimScope;
		focusBlurRef.current = focusBlur;
		smartPasteRef.current = smartPaste;
		onUploadImageRef.current = onUploadImage;
		readOnlyRef.current = readOnly;

		const reportLastEdit = useCallback(() => {
			reportTimersRef.current.forEach(clearTimeout);
			const edit = unreportedEditRef.current;
			if (!edit) return;
			unreportedEditRef.current = null;
			// The bus carries the whole document (body + this pane's frontmatter).
			try {
				bridgeSessionRef.current?.handleRichUpdate(readDocumentRef.current());
			} finally {
				onChangeRef.current?.(edit);
			}
		}, []);

		const reportSoon = useCallback(() => {
			const shareTree = () => {
				const { canonical, frontmatter } = seededRef.current;
				if (!canonical) return;
				const body = readBodyRef.current();
				readTree(composeFrontmatter(metaRef.current, body, frontmatter));
			};
			reportTimersRef.current.forEach(clearTimeout);
			reportTimersRef.current = [
				readBodyRef.current,
				shareTree,
				reportLastEdit,
			].map((step) => setTimeout(step, REPORT_DELAY_MS));
		}, [reportLastEdit]);

		useEditor((root) => {
			rootRef.current = root;
			const reportEdit = () => {
				reportLastEdit();
				return false;
			};
			const isEdit = (tr: Transaction): boolean => {
				const cause = tr.getMeta("appendedTransaction") ?? tr;
				return (
					tr.docChanged &&
					!programmaticRef.current &&
					cause.getMeta("addToHistory") !== false
				);
			};
			const editor = Editor.make()
				.config((ctx) => {
					ctx.set(rootCtx, root);
					ctx.set(defaultValueCtx, "");
					ctx.set(preserveSourceCtx, true);
					ctx.update(remarkStringifyOptionsCtx, (options) => ({
						...options,
						...CANONICAL_STRINGIFY,
					}));
					// Smart paste: re-enter pasted or dropped rich HTML through the
					// canonical HTML→Markdown converter, then the Milkdown parser — NOT
					// ProseMirror's own clipboard DOM parser. That keeps the lossless
					// canonical invariant. Off (or no text/html) returns false and
					// Milkdown's default commonmark/gfm clipboard parse runs instead,
					// after transformPasted has made its result safe.
					// editorViewOptionsCtx takes Partial<Omit<DirectEditorProps,
					// "state">>, so handlePaste sits at the top level (it is an
					// EditorProps hook), not under an `editorProps` key.
					ctx.set(editorViewOptionsCtx, {
						editable: () => !readOnlyRef.current,
						transformPasted: (slice, view) =>
							view.dragging ? slice : withoutUnsafeContent(slice),
						handlePaste: (view, event, pasted) => {
							// Image branch (plan 008) — runs BEFORE the smart-paste text/html
							// path so a pasted image is never treated as text. An image item
							// in the clipboard uploads to Convex storage, then inserts a
							// canonical `image` node at the caret.
							const uploader = onUploadImageRef.current;
							const items = event.clipboardData?.items;
							const imageFile = items
								? [...items]
										.map((i) => (i.kind === "file" ? i.getAsFile() : null))
										.find((f): f is File => !!f && isImageFile(f))
								: undefined;
							if (imageFile && uploader) {
								event.preventDefault();
								insertUploadedImage(
									getViewRef.current,
									placesRef.current,
									uploader,
									imageFile,
									view.state.selection.head,
									reportLastEdit,
								);
								return true;
							}
							const html = event.clipboardData?.getData("text/html");
							if (view.state.selection.$from.parent.type.spec.code) {
								if (!html || event.clipboardData?.getData("text/plain"))
									return false;
								const tr = view.state.tr.insertText(plainTextOf(pasted));
								view.dispatch(tr.scrollIntoView().setMeta("uiEvent", "paste"));
								return true;
							}
							if (!smartPasteRef.current) return false;
							if (!html) return false; // no rich content — default paste
							const md = markdownFromHtml(html);
							if (!md.trim()) {
								const text = event.clipboardData?.getData("text/plain");
								if (text) view.pasteText(text);
								return true;
							}
							const parser = parserRef.current;
							if (!parser) return false;
							const doc = parser(md);
							if (!doc) return false;
							// Insert the parsed slice at the current selection. This is a
							// normal user edit (no programmaticRef / BRIDGE_META), so it
							// reaches sync like typing does, as its own undo step.
							const slice = sliceToInsert(doc);
							const { from, to } = view.state.selection;
							const tr = trimSpacesAround(view.state.tr, from, to, slice);
							tr.replaceSelection(slice);
							view.dispatch(tr.scrollIntoView().setMeta("uiEvent", "paste"));
							return true;
						},
						handleDrop: (view, event, droppedSlice) => {
							// Drag-dropped image (plan 008) → Convex storage, inserted at the
							// drop coordinates (falls back to the caret). HTML from outside
							// takes the smart-paste route, or lands as text in a code block. The
							// editor's own drags fall through to ProseMirror's default handling.
							const uploader = onUploadImageRef.current;
							const files = event.dataTransfer?.files;
							const file = files
								? [...files].find((f) => isImageFile(f))
								: undefined;
							const dropPos = view.posAtCoords({
								left: event.clientX,
								top: event.clientY,
							});
							const pos = dropPos?.pos ?? view.state.selection.head;
							if (file && uploader) {
								event.preventDefault();
								insertUploadedImage(
									getViewRef.current,
									placesRef.current,
									uploader,
									file,
									pos,
									reportLastEdit,
								);
								return true;
							}
							const { doc } = view.state;
							if (view.dragging) return false;
							const html = event.dataTransfer?.getData("text/html");
							const text = event.dataTransfer?.getData("text/plain");
							if (!html) return false;
							if (doc.resolve(pos).parent.type.spec.code) {
								if (text) return false;
								const tr = view.state.tr.insertText(
									plainTextOf(droppedSlice),
									pos,
								);
								view.dispatch(tr.setMeta("uiEvent", "drop"));
								return true;
							}
							if (!smartPasteRef.current) return false;
							const md = markdownFromHtml(html);
							if (!md.trim()) {
								if (!text) return true;
								const caret = Selection.near(doc.resolve(pos));
								view.dispatch(view.state.tr.setSelection(caret));
								view.pasteText(text);
								return true;
							}
							const dropped = parserRef.current?.(md);
							if (!dropped) return false;
							const slice = sliceToInsert(dropped);
							const at = dropPoint(doc, pos, slice) ?? pos;
							const tr = trimSpacesAround(view.state.tr, at, at, slice);
							const target = tr.mapping.map(at);
							const before = tr.mapping.maps.length;
							tr.replaceRange(target, target, slice);
							const end = tr.mapping.slice(before).map(target);
							tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
							view.focus();
							view.dispatch(tr.setMeta("uiEvent", "drop"));
							return true;
						},
					});
					ctx.set(rectoSlash.key, {
						view: (view) =>
							new SlashMenuView(view, (entry) => {
								const created = editorRef.current;
								if (!created) return;
								entry.run(created.ctx);
								reportLastEdit();
							}),
					});
					ctx.set(rectoSelectionTooltip.key, {
						view: (view) => new SelectionToolbarView(view),
					});
				})
				.use(canonicalCommonmark)
				.use(canonicalGfm)
				.use(rectoSlash)
				.use(rectoSelectionTooltip)
				.use(
					// Focus mode: dim-decoration + typewriter centering. One long-lived
					// plugin reads live settings via refs (Decision: no editor rebuild).
					$prose(
						() =>
							new Plugin({
								key: focusPluginKey,
								props: {
									attributes: (): { [name: string]: string } => {
										const classes = [
											// Blur takes the place of dimming while both are on.
											focusDimRef.current &&
												!focusBlurRef.current &&
												"recto-focus-dim",
											focusBlurRef.current && "recto-focus-blur",
										].filter(Boolean);
										return {
											"aria-label": "Document text",
											...(classes.length ? { class: classes.join(" ") } : {}),
										};
									},
									decorations: (state) => {
										if (focusBlurRef.current)
											return focusBlurDecorations(state);
										if (!focusDimRef.current) return DecorationSet.empty;
										const range = activeRichRange(state, focusScopeRef.current);
										if (!range || range.to <= range.from) {
											return DecorationSet.empty;
										}
										return DecorationSet.create(state.doc, [
											Decoration.inline(range.from, range.to, {
												class: "recto-focus-active",
											}),
										]);
									},
								},
								view: () => ({
									update: (v, prev) => {
										if (!typewriterRef.current) return;
										const sel = v.state.selection;
										// iA caveat: never recenter while a selection is being made.
										if (!sel.empty) return;
										const moved =
											!prev.selection.eq(sel) || !prev.doc.eq(v.state.doc);
										if (!moved) return;
										// Defer: scrolling synchronously inside update() can race
										// ProseMirror's own DOM write; rAF lets layout settle.
										requestAnimationFrame(() => centerCaret(v));
									},
								}),
							}),
					),
				)
				.use($prose(() => checksPlugin()))
				// Comment highlights (plan 010 Phase B) — display-only $prose plugin;
				// marks arrive via tr meta and are located by searching for the quote.
				.use($prose(() => commentPlugin()))
				.use($prose(() => writingPlugin()))
				.use($prose(() => writingPlugin(labPluginKey, setLabMeta)))
				// Writing flags: `<!--flag: note-->` drawn as a flag glyph.
				.use($prose(() => flagPlugin()))
				.use(
					$prose(
						() =>
							new Plugin({
								props: {
									handleDOMEvents: {
										paste: reportEdit,
										drop: reportEdit,
										blur: reportEdit,
									},
								},
								filterTransaction: (tr) => !readOnlyRef.current || !isEdit(tr),
								state: {
									init: () => null,
									apply: (tr) => {
										placesRef.current.move((at, side) => {
											const moved = tr.mapping.mapResult(at, side);
											return moved.deletedAcross ? null : moved.pos;
										});
										if (!isEdit(tr)) return null;
										const cause = tr.getMeta("appendedTransaction") ?? tr;
										bridgeSessionRef.current?.supersedeRawUpdates();
										unreportedEditRef.current = {
											structural:
												isOutsideContent(cause) ||
												unreportedEditRef.current?.structural,
										};
										reportSoon();
										return null;
									},
								},
								view: () => ({
									update: () => {
										if (unreportedEditRef.current?.structural) reportLastEdit();
									},
								}),
							}),
					),
				);

			if (localHistoryRef.current) {
				const historyModule = import("@milkdown/prose/history").catch(
					() => null,
				);
				editor
					.use(
						$proseAsync(async () => {
							const mod = await historyModule;
							return mod ? mod.history() : new Plugin({});
						}),
					)
					.use(
						$proseAsync(async () => {
							const mod = await historyModule;
							if (!mod) return new Plugin({});
							return keymap({
								"Mod-z": mod.undo,
								"Shift-Mod-z": mod.redo,
								"Mod-y": mod.redo,
							});
						}),
					);
			}

			editor
				.create()
				.then((created) => {
					editorRef.current = created;
					parserRef.current = created.ctx.get(parserCtx);
					keepSourceOfEditedDocuments(created.ctx);
					showSeedRef.current(true);
					try {
						const view = created.ctx.get(editorViewCtx);
						if (pendingCommentMarksRef.current) {
							view.dispatch(
								view.state.tr.setMeta(
									setCommentMeta,
									pendingCommentMarksRef.current,
								),
							);
						}
						if (pendingWritingMarksRef.current) {
							view.dispatch(
								view.state.tr.setMeta(
									setWritingMeta,
									pendingWritingMarksRef.current,
								),
							);
						}
						if (pendingLabMarksRef.current) {
							view.dispatch(
								view.state.tr.setMeta(setLabMeta, pendingLabMarksRef.current),
							);
						}
					} catch {}
				})
				.catch(() => {});

			return editor;
		}, []);

		// Toggling focus settings doesn't itself dispatch a transaction, so the dim
		// decoration would only update on the next edit/caret move. Poke the view with
		// a no-op transaction so the new state applies immediately.
		// biome-ignore lint/correctness/useExhaustiveDependencies: editorRef is a stable ref; we intentionally re-poke only on focus-setting changes
		useEffect(() => {
			const editor = editorRef.current;
			if (!editor) return;
			try {
				const view = editor.ctx.get(editorViewCtx);
				view.dispatch(view.state.tr.setMeta(focusPluginKey, true));
				if (typewriter) requestAnimationFrame(() => centerCaret(view));
			} catch {
				// editor still mounting — the plugin reads live refs on its first render
			}
		}, [typewriter, focusDim, focusDimScope, focusBlur]);

		// biome-ignore lint/correctness/useExhaustiveDependencies: the view reads `readOnly` through its ref, and has to look again
		useEffect(() => {
			getViewRef.current()?.setProps({});
		}, [readOnly]);

		useLayoutEffect(() => {
			window.addEventListener("pagehide", reportLastEdit);
			return () => {
				window.removeEventListener("pagehide", reportLastEdit);
				cancelWarmCanonicalRef.current?.();
				cancelWarmCanonicalRef.current = null;
				reportLastEdit();
				placesRef.current.releaseAll();
			};
		}, [reportLastEdit]);

		const placeInRichText = (
			markdown: string,
			offset: number,
		): number | null => {
			const editor = editorRef.current;
			const parse = parserRef.current;
			if (!editor || !parse) return null;
			const { doc } = editor.ctx.get(editorViewCtx).state;
			const mark = (text: string, offset: number): Marked | null => {
				const [sentinel] = sentinelsFor(text) ?? [];
				if (!sentinel) return null;
				const doc = parse(
					text.slice(0, offset) + sentinel + text.slice(offset),
				);
				let at = -1;
				doc?.descendants((node, pos) => {
					const index = node.text?.indexOf(sentinel) ?? -1;
					if (index >= 0) at = pos + index;
					return at < 0;
				});
				return at < 0 ? null : { doc, at, size: sentinel.length };
			};
			const near = placeInPassage(doc, markdown, offset, parse, mark);
			if (near !== null) return near;
			const { frontmatter, body } = splitFrontmatter(markdown);
			const at = clampOffset(offset - frontmatter.length, body.length);
			const found =
				mark(body, at) ?? mark(body, body.lastIndexOf("\n", at - 1) + 1);
			return found && clampOffset(found.at, doc.content.size);
		};

		const writeAlone = (editor: Editor, doc: PMNode): string => {
			const written = editor.ctx.get(serializerCtx)(doc);
			return seededRef.current.canonical ? normalizeMarkdown(written) : written;
		};

		const getMarkdownCaret = (): number | null => {
			const editor = editorRef.current;
			const view = getViewRef.current();
			if (!editor || !view) return null;
			const markdown = readDocumentRef.current();
			const write = (doc: PMNode) => writeAlone(editor, doc);
			const near = passageAround(view.state, markdown, write);
			const found = near && asideFromTrees(() => caretIn(near, write));
			if (near && found !== null) return near.at + found;
			const [sentinel] = sentinelsFor(markdown) ?? [];
			const marked = sentinel ? markCaretRef.current(sentinel) : null;
			return sentinel && marked !== null
				? caretOffsetIn(marked, sentinel, markdown)
				: null;
		};

		const getMarkdownSelection = (): { from: number; to: number } | null => {
			const editor = editorRef.current;
			if (!editor) return null;
			try {
				const { state } = editor.ctx.get(editorViewCtx);
				const { empty, from, to } = state.selection;
				if (empty) {
					const caret = getMarkdownCaret();
					return caret === null ? null : { from: caret, to: caret };
				}
				const isObject = holdsObject(state.doc, from, to);
				if (!isObject && !state.doc.textBetween(from, to).trim()) return null;
				const markdown = readDocumentRef.current();
				const alone = (doc: PMNode) => writeAlone(editor, doc);
				const near = passageAround(state, markdown, alone);
				const range = near && asideFromTrees(() => selectionIn(near, alone));
				if (near && range)
					return { from: near.at + range.from, to: near.at + range.to };
				const serialize = editor.ctx.get(documentSerializerCtx);
				return selectionIn({ state, markdown }, (doc) =>
					toDocument(
						seededRef.current,
						metaRef.current,
						serialize(doc, markdownSourceKey.getState(state)),
					),
				);
			} catch {
				return null;
			}
		};

		useImperativeHandle(ref, () => ({
			reportLastEdit,
			hasUnreportedEdit: () => unreportedEditRef.current !== null,
			seed(markdown: string, opts?: { programmatic?: boolean }) {
				reportLastEdit();
				// Peel off frontmatter: ProseMirror only renders the body; the header
				// inputs reflect title/subtitle via onMeta.
				const { meta, frontmatter, body } = splitFrontmatter(markdown);
				hasSeededRef.current = true;
				metaRef.current = meta;
				const normalized = normalizeMarkdown(markdown);
				const isCanonical = normalized === markdown;
				cancelWarmCanonicalRef.current?.();
				cancelWarmCanonicalRef.current = isCanonical
					? null
					: whenIdle(() => {
							cancelWarmCanonicalRef.current = null;
							readTree(normalized);
						});
				seededRef.current = {
					frontmatter,
					body,
					canonical: isCanonical,
				};
				lastReadRef.current = {
					seeded: seededRef.current,
					meta,
					body,
					markdown,
				};
				bridgeSessionRef.current?.setMarkdown(markdown);
				onMetaRef.current?.(meta);
				showSeedRef.current(opts?.programmatic ?? false);
			},
			takeChanges(this: EditorHandle, markdown: string) {
				reportLastEdit();
				const editor = editorRef.current;
				const { meta, frontmatter, body } = splitFrontmatter(markdown);
				if (editor && frontmatter === seededRef.current.frontmatter) {
					const oldBody = splitFrontmatter(readDocumentRef.current()).body;
					const wasCanonical = seededRef.current.canonical;
					programmaticRef.current = true;
					let applied: applyChange.IncrementalApplyResult = {
						mode: "none",
						canonical: false,
					};
					try {
						applied = applyChange.applyIncrementalBody(editor, oldBody, body, {
							programmatic: true,
							preserveCaretBlock: true,
							canonical: wasCanonical,
						});
					} finally {
						programmaticRef.current = false;
					}
					if (applied.mode !== "none") {
						metaRef.current = meta;
						const nextCanonical =
							applied.canonical &&
							(wasCanonical ||
								frontmatter === "" ||
								normalizeMarkdown(`${frontmatter}x\n`) === `${frontmatter}x\n`);
						seededRef.current = {
							frontmatter,
							body,
							canonical: nextCanonical,
						};
						lastReadRef.current = {
							seeded: seededRef.current,
							meta,
							body,
							markdown,
						};
						bridgeSessionRef.current?.setMarkdown(markdown);
						onMetaRef.current?.(meta);
						return;
					}
				}
				const before = readDocumentRef.current();
				const [sentinel] = sentinelsFor(before + markdown) ?? [];
				const marked = sentinel ? markCaretRef.current(sentinel) : null;
				this.seed(markdown, { programmatic: true });
				if (!sentinel || marked === null) return;
				if (!splitFrontmatter(before).body.trim()) return;

				const edits = carryEdits(marked, before, markdown);
				const { body: markedBody } = splitFrontmatter(
					applyEdits(marked, edits),
				);
				if (
					showMarkedRef.current(markedBody, sentinel) &&
					isCarriedAs(
						readDocumentRef.current(),
						markdown,
						markCaretRef.current(sentinel) ?? "",
						sentinel,
					)
				) {
					return;
				}
				showSeedRef.current(true);
				const caret = caretOffsetIn(marked, sentinel, before);
				this.importMarkdownCaret?.(
					markdown,
					carryOffset(before, markdown, caret ?? before.length),
				);
			},
			getCanonicalMarkdown() {
				return readDocumentRef.current();
			},
			setMeta(meta: DocumentMeta) {
				if (readOnlyRef.current) return;
				metaRef.current = meta;
				unreportedEditRef.current ??= {};
				reportLastEdit();
			},
			showHeader(meta: DocumentMeta, frontmatter: string) {
				const seeded = seededRef.current;
				const isSame = JSON.stringify(meta) === JSON.stringify(metaRef.current);
				if (isSame && seeded.frontmatter === frontmatter) return;
				metaRef.current = meta;
				seededRef.current = { ...seeded, frontmatter };
				if (!isSame) onMetaRef.current?.(meta);
			},
			exportCaret(): CaretPosition {
				const editor = editorRef.current;
				if (!editor) return { offset: 0, anchor: 0, head: 0 };
				try {
					const view = editor.ctx.get(editorViewCtx);
					const { anchor, head } = view.state.selection;
					return exportCaretFromCm(anchor, head);
				} catch {
					return { offset: 0, anchor: 0, head: 0 };
				}
			},
			importCaret(caret: CaretPosition) {
				const editor = editorRef.current;
				if (!editor) return;
				try {
					const view = editor.ctx.get(editorViewCtx);
					const { anchor, head } = importCaretToCm(
						view.state.doc.content.size,
						caret,
					);
					const tr = view.state.tr.setSelection(
						TextSelection.between(
							view.state.doc.resolve(anchor),
							view.state.doc.resolve(head),
						),
					);
					tr.setMeta(BRIDGE_META, true);
					tr.setMeta("addToHistory", false);
					view.dispatch(tr);
				} catch {
					// best-effort caret restore
				}
			},
			importMarkdownCaret(markdown: string, offset: number) {
				const editor = editorRef.current;
				const found = placeInRichText(markdown, offset);
				if (!editor || found === null) return;
				const view = editor.ctx.get(editorViewCtx);
				view.dispatch(
					view.state.tr
						.setSelection(TextSelection.near(view.state.doc.resolve(found), -1))
						.setMeta(BRIDGE_META, true)
						.setMeta("addToHistory", false),
				);
			},
			showRange(from: number, to: number) {
				const editor = editorRef.current;
				if (!editor) return;
				const markdown = readDocumentRef.current();
				const start = placeInRichText(markdown, from);
				const end = placeInRichText(markdown, to);
				if (start === null || end === null) return;
				const view = editor.ctx.get(editorViewCtx);
				const { doc } = view.state;
				view.dispatch(
					view.state.tr
						.setSelection(
							TextSelection.between(doc.resolve(start), doc.resolve(end)),
						)
						.setMeta(BRIDGE_META, true)
						.setMeta("addToHistory", false),
				);
				centerCaret(view);
			},
			isFocused() {
				const editor = editorRef.current;
				if (!editor) return false;
				try {
					const view = editor.ctx.get(editorViewCtx);
					return view.hasFocus();
				} catch {
					return false;
				}
			},
			getRootElement() {
				return rootRef.current;
			},
			focus() {
				const editor = editorRef.current;
				if (!editor) return;
				try {
					editor.ctx.get(editorViewCtx).focus();
				} catch {
					// editor still mounting
				}
			},
			runFormat(command: FormatCommand, opts?: { href?: string }) {
				const editor = editorRef.current;
				if (!editor) return;
				const runLink = (href: string) => {
					const view = editor.ctx.get(editorViewCtx);
					const link = view.state.schema.marks.link;
					if (view.state.selection.empty && link) {
						view.dispatch(
							view.state.tr.replaceSelectionWith(
								view.state.schema.text(href, [link.create({ href })]),
								false,
							),
						);
					} else {
						editor.action(callCommand(toggleLinkCommand.key, { href }));
					}
					view.focus();
				};
				const toggleHeading = (level: number) => {
					const { doc, selection } = editor.ctx.get(editorViewCtx).state;
					const blocks: PMNode[] = [];
					doc.nodesBetween(selection.from, selection.to, (node) => {
						if (node.isTextblock) blocks.push(node);
					});
					const written = blocks.filter((node) => node.content.size > 0);
					const targets = written.length > 0 ? written : blocks;
					const repeated =
						targets.length > 0 &&
						targets.every(
							(node) =>
								node.type.name === "heading" && node.attrs.level === level,
						);
					editor.action(
						repeated
							? callCommand(turnIntoTextCommand.key)
							: callCommand(wrapInHeadingCommand.key, level),
					);
				};
				try {
					// Keep edits flowing to sync — formatting is a real user edit, so
					// we do NOT mark it programmatic (that would suppress handleRichUpdate).
					switch (command) {
						case "bold":
							editor.action(callCommand(toggleStrongCommand.key));
							break;
						case "italic":
							editor.action(callCommand(toggleEmphasisCommand.key));
							break;
						case "strike":
							editor.action(callCommand(toggleStrikethroughCommand.key));
							break;
						case "code":
							editor.action(callCommand(toggleInlineCodeCommand.key));
							break;
						case "link": {
							const { href } = opts ?? {};
							if (href === undefined) {
								void askLink().then((answer) => {
									if (answer) runLink(answer);
									else editor.ctx.get(editorViewCtx).focus();
								});
								return;
							}
							runLink(href);
							break;
						}
						case "h1":
							toggleHeading(1);
							break;
						case "h2":
							toggleHeading(2);
							break;
						case "h3":
							toggleHeading(3);
							break;
						case "paragraph":
							editor.action(callCommand(turnIntoTextCommand.key));
							break;
						case "quote":
							editor.action(callCommand(wrapInBlockquoteCommand.key));
							break;
						case "bulletList":
							editor.action(callCommand(wrapInBulletListCommand.key));
							break;
						case "orderedList":
							editor.action(callCommand(wrapInOrderedListCommand.key));
							break;
						case "codeBlock":
							editor.action(callCommand(createCodeBlockCommand.key));
							break;
					}
					editor.ctx.get(editorViewCtx).focus();
				} catch {
					// editor still mounting / command unavailable — ignore
				}
			},
			flags: milkdownFlagEditing(getViewRef.current, placesRef.current),
			checks: milkdownChecks(getViewRef.current),
			metaphor: {
				reveal() {
					const view = getViewRef.current();
					const range = view && currentMetaphor(view.state);
					if (!range) return;
					const { node } = view.domAtPos(range.from);
					const element = node instanceof Element ? node : node.parentElement;
					element?.scrollIntoView({ block: "center" });
				},
				flagPlace(markdown, range) {
					const view = getViewRef.current();
					return view && metaphorFlagPlace(view.state.doc, markdown, range);
				},
			},
			getPmView() {
				const editor = editorRef.current;
				if (!editor) return null;
				try {
					return editor.ctx.get(editorViewCtx);
				} catch {
					return null;
				}
			},
			getParser() {
				return parserRef.current;
			},
			getMarkdownCaret,
			getMarkdownSelection,
			getCaretSectionMarkdown() {
				const editor = editorRef.current;
				if (!editor) return null;
				try {
					const { doc, selection } = editor.ctx.get(editorViewCtx).state;
					const range = caretSectionRange(doc, selection.head);
					return editor.action(getMarkdown(range)).trim() || null;
				} catch {
					return null;
				}
			},
			captureAiSelection() {
				const editor = editorRef.current;
				if (!editor) return null;
				try {
					const view = editor.ctx.get(editorViewCtx);
					const { doc, selection } = view.state;
					const { from, to } = selection;
					if (to <= from) return null;
					const markdown = editor.action(getMarkdown({ from, to })).trim();
					if (!markdown) return null;
					const serialize = editor.ctx.get(documentSerializerCtx);
					const sources = markdownSourceKey.getState(view.state);
					const meta = metaRef.current;
					const seeded = seededRef.current;
					const parse = editor.ctx.get(parserCtx);
					return {
						markdown,
						replace: (replacement: string) => {
							try {
								const nextDoc = replaceMarkdownSelection({
									doc,
									selection,
									replacement,
									parse,
								});
								if (!nextDoc) return null;
								return toDocument(seeded, meta, serialize(nextDoc, sources));
							} catch {
								return null;
							}
						},
					};
				} catch {
					return null;
				}
			},
			setWritingMarks(marks: WritingMark[]) {
				pendingWritingMarksRef.current = marks;
				const editor = editorRef.current;
				if (!editor) return;
				try {
					const view = editor.ctx.get(editorViewCtx);
					view.dispatch(view.state.tr.setMeta(setWritingMeta, marks));
				} catch {}
			},
			setLabMarks(marks: WritingMark[]) {
				pendingLabMarksRef.current = marks;
				const editor = editorRef.current;
				if (!editor) return;
				try {
					const view = editor.ctx.get(editorViewCtx);
					view.dispatch(view.state.tr.setMeta(setLabMeta, marks));
				} catch {}
			},
			setCommentHighlights(marks: CommentMark[]) {
				pendingCommentMarksRef.current = marks;
				const editor = editorRef.current;
				if (!editor) return;
				try {
					const view = editor.ctx.get(editorViewCtx);
					view.dispatch(view.state.tr.setMeta(setCommentMeta, marks));
				} catch {}
			},
		}));

		return <Milkdown />;
	},
);

type MilkdownEditorProps = {
	onChange?: (change: EditorChange) => void;
	className?: string;
	bridgeSession?: BridgeSession | null;
	onMeta?: (meta: DocumentMeta) => void;
	typewriter?: boolean;
	focusDim?: boolean;
	focusDimScope?: FocusScope;
	/** Focus blur — every block but the caret's blurred by distance. */
	focusBlur?: boolean;
	/** Smart paste — convert pasted or dropped rich HTML into canonical Markdown (plan 007). */
	smartPaste?: boolean;
	/** Upload a pasted/dropped image and resolve to a servable URL + alt (plan 008). */
	onUploadImage?: (file: File | Blob) => Promise<{ url: string; alt: string }>;
	/** Show the text, but take no change except a seed (ADR-44). */
	readOnly?: boolean;
	localHistory?: boolean;
	onReady?: () => void;
};

export const MilkdownEditor = forwardRef<
	MilkdownEditorHandle,
	MilkdownEditorProps
>(function MilkdownEditor(
	{
		onChange,
		className,
		bridgeSession,
		onMeta,
		typewriter,
		focusDim,
		focusDimScope,
		focusBlur,
		smartPaste,
		onUploadImage,
		readOnly,
		localHistory,
		onReady,
	},
	ref,
) {
	return (
		<MilkdownProvider>
			<div className={className}>
				<MilkdownEditorInner
					ref={ref}
					onChange={onChange}
					bridgeSession={bridgeSession}
					onMeta={onMeta}
					typewriter={typewriter}
					focusDim={focusDim}
					focusDimScope={focusDimScope}
					focusBlur={focusBlur}
					smartPaste={smartPaste}
					onUploadImage={onUploadImage}
					readOnly={readOnly}
					localHistory={localHistory}
					onReady={onReady}
				/>
			</div>
		</MilkdownProvider>
	);
});
