"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { DraftConflictNotice } from "@/components/sync/draft-conflict-notice";
import { ShareEndedNotice } from "@/components/sync/share-ended-notice";
import { DocumentHeader } from "@/components/workspace/document-header";
import {
	EditorLoading,
	EditorSkeleton,
	LoadFailed,
	OpeningNotice,
} from "@/components/workspace/editor-loading";
import { EmptyPaneBound } from "@/components/workspace/empty-pane";
import { InitialRichProse } from "@/components/workspace/initial-rich-prose";
import { PaneShell } from "@/components/workspace/pane-shell";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
	type CodeMirrorEditorHandle,
	SEARCH_EVENT,
} from "@/lib/editor/codemirror";
import { FORMAT_EVENT, type FormatEventDetail } from "@/lib/editor/format";
import {
	createPreviewHandle,
	type EditorChange,
	type EditorHandle,
} from "@/lib/editor/handle";
import { uploadImage } from "@/lib/editor/image-upload";
import {
	codeEditor,
	editorForMode,
	loadEditors,
	previewPane,
	richEditor,
} from "@/lib/editor/load";
import type { MilkdownEditorHandle } from "@/lib/editor/milkdown";
import { scrollerOf } from "@/lib/editor/scroller";
import {
	EDITOR_CHANGE_EVENT,
	FOCUS_EDITOR_EVENT,
	FOCUS_PANE_EVENT,
	LAB_MARKS_EVENT,
	SET_DOCUMENT_LANGUAGE_EVENT,
	SWITCH_MODE_EVENT,
} from "@/lib/events";
import { exportHtml } from "@/lib/export/load";
import { dispatchFocusEditor } from "@/lib/keyboard/app-shortcuts";
import { proseAnalysis } from "@/lib/lint/load";
import { useLiveQuery } from "@/lib/live-query/use-live-query";
import { useLazyModule } from "@/lib/loading/lazy-module";
import { whenIdle } from "@/lib/loading/when-idle";
import {
	composeFrontmatter,
	type DocumentMeta,
	EMPTY_META,
	normalizeMarkdown,
	splitFrontmatter,
} from "@/lib/markdown";
import type { Mode, VimSubMode } from "@/lib/modes/types";
import { writingChecks } from "@/lib/proofing/load";
import { useWritingCheck } from "@/lib/proofing/use-writing-check";
import {
	SET_COMMENTS_EVENT,
	type SetCommentsDetail,
} from "@/lib/review/summon";
import { useStudioSettingsContext } from "@/lib/studio/settings-context";
import { useIsMobile } from "@/lib/studio/use-is-mobile";
import { toast } from "@/lib/ui/toast";
import { cn } from "@/lib/utils";
import {
	activePaneSnapshot,
	type PaneSnapshot,
} from "@/lib/workspace/pane-snapshot";
import type { PaneLeaf } from "@/lib/workspace/types";
import {
	useBridgeSession,
	useDocumentSyncFor,
	useWorkspace,
} from "@/lib/workspace/workspace-context";
import type { LabMarksDetail } from "@/lib/writing/lab";
import { type WritingMark, writingMarksFor } from "@/lib/writing/marks";
import { readerMarkdown } from "@/lib/writing/reader";
import { ghostRangesFor } from "@/lib/writing/state";

/**
 * Convex's HTTP-actions origin (`.convex.site`), a different host from the
 * WebSocket API (`.convex.cloud`). Derived rather than required as its own
 * variable so an environment that only sets `NEXT_PUBLIC_CONVEX_URL` still
 * uploads.
 */
const CONVEX_SITE_URL = (
	process.env.NEXT_PUBLIC_CONVEX_SITE_URL ??
	(process.env.NEXT_PUBLIC_CONVEX_URL ?? "").replace(
		/\.convex\.cloud$/,
		".convex.site",
	)
).replace(/\/$/, "");

const CATCH_UP_DELAY_MS = 100;

export type CompareDraft = (
	documentId: Id<"documents">,
	nodeId: string,
) => void;

type PaneEditorProps = {
	leaf: PaneLeaf;
	isActive: boolean;
	onFocus: () => void;
	onOpenSwitcher: () => void;
	onCreate: () => void;
	onCompareDraft: CompareDraft;
	/** Whether this pane can be closed (more than one pane open). */
	canClose: boolean;
	onClose: () => void;
};

const FOCUS_WITHOUT_RING: FocusOptions & { focusVisible: boolean } = {
	focusVisible: false,
};

function focusEditor(handle: EditorHandle, isStillActive: () => boolean): void {
	handle.focus();
	requestAnimationFrame(() => {
		if (isStillActive()) handle.focus();
	});
}

function isTextFieldOutside(
	element: Element | null,
	area: HTMLElement | null,
): boolean {
	return Boolean(
		element?.matches("input, textarea, [contenteditable=true]") &&
			!area?.contains(element),
	);
}

function isShowing(handle: EditorHandle, markdown: string): boolean {
	const live = handle.getCanonicalMarkdown();
	return live === markdown || live === normalizeMarkdown(markdown);
}

/** Per-leaf editor surface; parent keys by paneId for stable mount. */
export function PaneEditor({
	leaf,
	isActive,
	onFocus,
	onOpenSwitcher,
	onCreate,
	onCompareDraft,
	canClose,
	onClose,
}: PaneEditorProps) {
	const { actions, registry, workspace, getDocumentHistory } = useWorkspace();
	const activePaneId = workspace?.activePaneId ?? null;
	const settings = useStudioSettingsContext();
	const { smartPaste, typewriter, focusDim, focusDimScope, focusBlur } =
		settings;
	// Typewriter fights the mobile soft keyboard (which manages the viewport
	// itself), so disable centering on phones; dimming stays on for all viewports.
	// Focus blur brings typewriter scrolling with it: the sharp line stays put.
	const isMobile = useIsMobile();
	const typewriterEffective = (typewriter || focusBlur) && !isMobile;
	const richRef = useRef<MilkdownEditorHandle>(null);
	const cmRef = useRef<CodeMirrorEditorHandle>(null);
	const previewRef = useRef<HTMLDivElement>(null);
	const [vimSubMode, setVimSubMode] = useState<VimSubMode>("normal");
	const [editorReady, setEditorReady] = useState(false);
	const [richReadyDocId, setRichReadyDocId] = useState<Id<"documents"> | null>(
		null,
	);
	const CodeMirrorEditor = useLazyModule(codeEditor)?.CodeMirrorEditor;
	const MilkdownEditor = useLazyModule(richEditor)?.MilkdownEditor;
	const PreviewPane = useLazyModule(previewPane)?.PreviewPane;
	const shownPreviewRef = useRef({ documentId: leaf.documentId, markdown: "" });
	const loadedEditors = `${Boolean(MilkdownEditor)}:${Boolean(CodeMirrorEditor)}`;
	// A mode switch snapshots the outgoing lens's text so the incoming one has
	// something to seed from. It is only valid while the published projection is
	// unchanged: pinning the pane to it indefinitely hid every remote projection
	// and let a switch back flush the stale snapshot under the adopted node.
	const [paneSnapshot, setPaneSnapshot] = useState<PaneSnapshot>(null);
	const [leftCaret, setLeftCaret] = useState<{
		documentId: Id<"documents"> | null;
		markdown: string;
		offset: number;
	} | null>(null);
	// Title/subtitle frontmatter surfaced as the rich-mode header. Milkdown reports
	// it via onMeta (on seed); the header writes back via richRef.setMeta.
	const [headerMeta, setHeaderMeta] = useState<DocumentMeta>({ ...EMPTY_META });
	const headerMetaRef = useRef(headerMeta);
	headerMetaRef.current = headerMeta;

	const handleMetaChange = useCallback((meta: DocumentMeta) => {
		setHeaderMeta(meta);
		richRef.current?.setMeta(meta);
	}, []);

	const documentId = leaf.documentId;
	const pendingCaret = leftCaret?.documentId === documentId ? leftCaret : null;
	// Image paste/drop (plan 008) — upload to Convex storage, then the editor's
	// paste/drop handler (CodeMirror or Milkdown) inserts a canonical image. The
	// URL resolve happens inside an event handler, so use the imperative client
	// (not a reactive useQuery).
	// One POST to Convex's HTTP endpoint, which stores the bytes and records who
	// owns them before answering. Splitting those two steps across the network
	// is what left files unattributed (ADR-21).
	const { getToken, userId } = useAuth();
	const showRecordedRef = useRef(() => {});
	const activePaneIdRef = useRef(activePaneId);
	activePaneIdRef.current = activePaneId;
	const onFocusRef = useRef(onFocus);
	onFocusRef.current = onFocus;
	const uploadInto = useCallback(
		async (editor: { current: EditorHandle | null }, file: File | Blob) => {
			const surface = editor.current?.getRootElement();
			if (activePaneIdRef.current !== leaf.paneId) onFocusRef.current();
			const image = await uploadImage({
				file,
				siteUrl: CONVEX_SITE_URL,
				getToken: () => getToken({ template: "convex" }),
			});
			const shown = modeRef.current === "rich" ? richRef : cmRef;
			const isShown =
				modeRef.current !== "preview" &&
				shown === editor &&
				surface &&
				editor.current?.getRootElement() === surface;
			const activeId = activePaneIdRef.current;
			const isWritingElsewhere =
				activeId !== leaf.paneId &&
				documentId !== null &&
				registry.isEditing(documentId, activeId);
			if (!isShown || isWritingElsewhere) {
				const message =
					"Image not added because you moved to another view. Add it again.";
				toast(message, "error");
				throw new Error(message);
			}
			showRecordedRef.current();
			return image;
		},
		[documentId, getToken, leaf.paneId, registry],
	);
	const handleRichImage = useCallback(
		(file: File | Blob) => uploadInto(richRef, file),
		[uploadInto],
	);
	const handleCodeImage = useCallback(
		(file: File | Blob) => uploadInto(cmRef, file),
		[uploadInto],
	);

	// Milkdown reports frontmatter on every seed. While the writer is editing the
	// header, IT is the source of truth — a seed's (possibly stale) metadata must
	// not clobber the title/subtitle being typed. Until the pane has its text,
	// nobody can have typed there, so the header takes what arrives.
	const paneSeededRef = useRef(false);
	const handleEditorMeta = useCallback((meta: DocumentMeta) => {
		const isInHeader = document.activeElement?.closest("[data-doc-header]");
		if (paneSeededRef.current && isInHeader) return;
		setHeaderMeta(meta);
	}, []);

	const sync = useDocumentSyncFor(documentId);
	const { data: documents } = useLiveQuery(
		api.documents.list,
		documentId ? {} : "skip",
	);
	const { data: sharedWithMe } = useLiveQuery(api.review.listSharedWithMe, {});
	const title =
		[...(documents ?? []), ...(sharedWithMe ?? [])].find(
			(d) => d._id === documentId,
		)?.title ??
		sync?.share?.title ??
		"Untitled";

	const paneMarkdown = activePaneSnapshot(
		paneSnapshot,
		sync?.projectionGeneration ?? "",
	);
	const markdown = paneMarkdown ?? sync?.markdown ?? "";
	const bridgeSession = useBridgeSession(documentId, markdown);
	const openingMarkdown =
		sync?.markdown === null && leaf.mode !== "preview"
			? sync.openingMarkdown
			: null;
	const initialRichMarkdown =
		leaf.mode === "rich"
			? (paneMarkdown ?? sync?.markdown ?? sync?.openingMarkdown ?? null)
			: null;
	const isOpening = openingMarkdown !== null;
	// `markdown === null` means the history hook has not decided what this
	// document shows yet (ADR-19 V2). An editor that takes typing would then hold
	// words the DAG has no place for, so the pane shows the opening text, read
	// only, or no editor at all.
	const loading =
		!editorReady || !sync || (sync.markdown === null && !isOpening);

	const modeRef = useRef(leaf.mode);
	modeRef.current = leaf.mode;

	const paneMarkdownRef = useRef(paneMarkdown);
	paneMarkdownRef.current = paneMarkdown;

	const settledProjectionRef = useRef("");
	const editor = editorForMode(leaf.mode);
	useEffect(() => {
		if (!documentId) return;
		void editor.load().catch(() => {});
	}, [documentId, editor]);
	const handleRichReady = useCallback(() => {
		setRichReadyDocId(documentId);
	}, [documentId]);
	const filledEditorRef = useRef<typeof editor | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another document, or an editor that goes or comes, starts a new opening
	useEffect(() => {
		paneSeededRef.current = false;
		settledProjectionRef.current = "";
		filledEditorRef.current = null;
		if (loading) setRichReadyDocId(null);
		setPaneSnapshot(null);
		setLeftCaret(null);
	}, [documentId, loading]);

	const getEditorHandle = useCallback((): EditorHandle | null => {
		if (isOpening) return null;
		if (modeRef.current === "rich") return richRef.current;
		if (modeRef.current === "raw" || modeRef.current === "vim") {
			return cmRef.current;
		}
		return createPreviewHandle(() => paneMarkdownRef.current ?? markdown);
	}, [markdown, isOpening]);

	// The writing check's re-check signal: it reads live editor text, never a
	// reactive query, so the editor keeps owning live state.
	const [changeTick, setChangeTick] = useState(0);
	const handleEditorChange = useCallback(
		(handle: EditorHandle | null, change?: EditorChange) => {
			sync?.handleEditorChange({ ...change, handle });
			setChangeTick((t) => t + 1);
			// The Lab drops a trim proposal and moves its findings on any edit.
			window.dispatchEvent(
				new CustomEvent(EDITOR_CHANGE_EVENT, { detail: { documentId } }),
			);
		},
		[sync, documentId],
	);
	const handleRichChange = useCallback(
		(change: EditorChange) => handleEditorChange(richRef.current, change),
		[handleEditorChange],
	);
	const handleCodeChange = useCallback(
		(change?: EditorChange) => handleEditorChange(cmRef.current, change),
		[handleEditorChange],
	);

	const documentLang =
		leaf.mode === "rich"
			? headerMeta.lang
			: splitFrontmatter(cmRef.current?.getCanonicalMarkdown() ?? markdown).meta
					.lang;

	const { needsBrowserSpelling, langTag } = useWritingCheck({
		userId,
		documentId,
		documentLang,
		settings,
		isActive,
		isEditing: editorReady && !isOpening && leaf.mode !== "preview",
		editor: leaf.mode === "rich" ? "rich" : "code",
		getSurface: () => getEditorHandle()?.checks ?? null,
		getAllSurfaces: () => [richRef.current?.checks, cmRef.current?.checks],
		beforeFix: () => sync?.flushHistory(),
		signal: `${changeTick}:${leaf.mode}:${loadedEditors}:${sync?.projectionGeneration ?? ""}`,
	});

	// Comment highlights (plan 010 Phase B): studio-shell owns the comment query +
	// anchoring and pushes located marks here for the ACTIVE pane only. We forward
	// them into whichever editors are mounted — CM takes resolved offsets, Milkdown
	// re-searches by quote. Display-only; the editor's document value is untouched.
	// A ref keeps the latest marks so a mode switch (fresh editor) can re-apply them.
	const lastCommentsRef = useRef<SetCommentsDetail>({ cm: [], pm: [] });
	useEffect(() => {
		if (!isActive) return;
		const onSetComments = (event: CustomEvent<SetCommentsDetail>) => {
			lastCommentsRef.current = event.detail;
			cmRef.current?.setCommentHighlights(event.detail.cm);
			richRef.current?.setCommentHighlights(event.detail.pm);
		};
		window.addEventListener(SET_COMMENTS_EVENT, onSetComments as EventListener);
		return () =>
			window.removeEventListener(
				SET_COMMENTS_EVENT,
				onSetComments as EventListener,
			);
	}, [isActive]);

	// Ghosts and alternatives (plan 026), derived from this document's history
	// once the text settles and drawn by both editors. Display only.
	// biome-ignore lint/correctness/useExhaustiveDependencies: loadedEditors re-applies the marks into an editor that just mounted
	useEffect(() => {
		if (!documentId || markdown === null || leaf.mode === "preview") return;
		let timer: ReturnType<typeof setTimeout>;
		const drawOnceSettled = () => {
			timer = setTimeout(() => {
				const handle = leaf.mode === "rich" ? richRef.current : cmRef.current;
				if (handle?.hasUnreportedEdit?.()) return drawOnceSettled();
				const live = handle?.getCanonicalMarkdown() ?? markdown;
				const marks = writingMarksFor(live, getDocumentHistory(documentId));
				cmRef.current?.setWritingMarks(marks);
				richRef.current?.setWritingMarks(marks);
			}, 200);
		};
		drawOnceSettled();
		return () => clearTimeout(timer);
	}, [documentId, markdown, leaf.mode, loadedEditors, getDocumentHistory]);

	// The Lab's cuts and findings (plan 026): studio-shell owns them and pushes
	// them here for the ACTIVE pane only, as it does comment highlights. A ref
	// keeps the latest so a freshly mounted editor gets them after a mode switch.
	const lastLabMarksRef = useRef<WritingMark[]>([]);
	useEffect(() => {
		if (!isActive) return;
		const onLabMarks = (event: CustomEvent<LabMarksDetail>) => {
			if (event.detail.documentId !== documentId) return;
			lastLabMarksRef.current = event.detail.marks;
			cmRef.current?.setLabMarks(event.detail.marks);
			richRef.current?.setLabMarks(event.detail.marks);
		};
		window.addEventListener(LAB_MARKS_EVENT, onLabMarks as EventListener);
		return () => {
			window.removeEventListener(LAB_MARKS_EVENT, onLabMarks as EventListener);
			lastLabMarksRef.current = [];
			cmRef.current?.setLabMarks([]);
			richRef.current?.setLabMarks([]);
		};
	}, [isActive, documentId]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: loadedEditors re-applies the marks into an editor that just mounted
	useEffect(() => {
		if (leaf.mode === "preview") return;
		// The incoming editor mounts after this commit; wait for it, as the
		// writing marks do.
		const timer = setTimeout(() => {
			cmRef.current?.setLabMarks(lastLabMarksRef.current);
			richRef.current?.setLabMarks(lastLabMarksRef.current);
		}, 200);
		return () => clearTimeout(timer);
	}, [leaf.mode, loadedEditors]);

	// Re-apply the latest comment marks into the editor that just became active on a
	// mode switch (the fresh editor starts without them).
	// biome-ignore lint/correctness/useExhaustiveDependencies: leaf.mode and loadedEditors re-apply current marks into the freshly mounted editor
	useEffect(() => {
		cmRef.current?.setCommentHighlights(lastCommentsRef.current.cm);
		richRef.current?.setCommentHighlights(lastCommentsRef.current.pm);
	}, [leaf.mode, loadedEditors]);

	useEffect(() => {
		if (!documentId) return;
		registry.acquire(documentId);
		return () => registry.release(documentId);
	}, [documentId, registry]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: loadedEditors starts the bounded wiring retry again once a view can exist
	useEffect(() => {
		if (!documentId || isOpening) return;
		registry.registerPane(documentId, {
			paneId: leaf.paneId,
			mode: leaf.mode,
			richRef,
			cmRef,
		});
		if (bridgeSession) {
			registry.setBridge(documentId, bridgeSession);
		}

		// Milkdown creates its ProseMirror view asynchronously, so getPmView()
		// can be null at register time and wireBridge would half-connect. Retry
		// (bounded) until both complementary editor views are live.
		let attempts = 0;
		let interval: number | null = null;
		if (!registry.wireBridge(documentId)) {
			interval = window.setInterval(() => {
				attempts += 1;
				if (registry.wireBridge(documentId) || attempts > 120) {
					if (interval !== null) window.clearInterval(interval);
					interval = null;
				}
			}, 40);
		}

		return () => {
			if (interval !== null) window.clearInterval(interval);
			registry.unregisterPane(documentId, leaf.paneId);
			// Re-evaluate so a removed pane disconnects its view and any
			// remaining complementary pair reconnects.
			registry.wireBridge(documentId);
		};
	}, [
		bridgeSession,
		documentId,
		isOpening,
		leaf.mode,
		leaf.paneId,
		loadedEditors,
		registry,
	]);

	useEffect(() => {
		if (documentId && sync) {
			const t = setTimeout(() => setEditorReady(true), 50);
			return () => clearTimeout(t);
		}
		setEditorReady(false);
	}, [documentId, sync]);

	const recordEverything = useCallback((): string | null => {
		if (!documentId) return null;
		getEditorHandle()?.reportLastEdit?.();
		sync?.flushHistory({ typedOnly: true });
		const history = getDocumentHistory(documentId);
		return history?.getHeldText() ?? history?.getRecordedText() ?? null;
	}, [documentId, sync, getDocumentHistory, getEditorHandle]);

	showRecordedRef.current = () => {
		if (!paneSeededRef.current || leaf.mode === "preview") return;
		const handle = getEditorHandle();
		const recorded = recordEverything();
		if (!handle || recorded === null || isShowing(handle, recorded)) return;
		const caret = handle.exportCaret();
		handle.seed(recorded, { programmatic: true });
		handle.importCaret(caret);
	};

	const followProjectionRef = useRef((): boolean => true);
	followProjectionRef.current = () => {
		if (!documentId || !sync || sync.markdown === null) return true;
		const handle = getEditorHandle();
		const isSettled =
			settledProjectionRef.current === sync.projectionGeneration;
		if (!isSettled && handle && paneMarkdown === null) {
			const primary = registry.getPrimaryHandle(documentId, activePaneId);
			if (primary === handle) {
				if (!isActive && !isShowing(handle, sync.markdown)) {
					showRecordedRef.current();
				}
			} else {
				if (primary && !isShowing(primary, sync.markdown)) return false;
				// The writer may be in this pane's body or its title/subtitle header.
				const pane = handle.getRootElement()?.closest("[data-pane-id]");
				if (pane?.contains(document.activeElement)) return false;
				if (!isShowing(handle, sync.markdown)) {
					const caret = handle.exportCaret();
					handle.seed(sync.markdown, { programmatic: true });
					handle.importCaret(caret);
				}
			}
		}
		settledProjectionRef.current = sync.projectionGeneration;
		return true;
	};

	const restoreFrameRef = useRef(0);
	const viewStateRef = useRef(leaf.viewState);
	viewStateRef.current = leaf.viewState;
	const restoreView = useCallback((handle: EditorHandle) => {
		const { selection, scrollTop } = viewStateRef.current;
		const { anchor, head } = selection ?? { anchor: 0, head: 0 };
		const restoreWhenShown = () => {
			if (!richRef.current?.getPmView() && !cmRef.current?.getCmView()) {
				restoreFrameRef.current = requestAnimationFrame(restoreWhenShown);
				return;
			}
			handle.importCaret({ offset: head, anchor, head });
			const scroller = scrollerOf(handle.getRootElement());
			if (scroller && scrollTop > 0) {
				scroller.scrollTop =
					scrollTop * (scroller.scrollHeight - scroller.clientHeight);
			}
		};
		restoreFrameRef.current = requestAnimationFrame(restoreWhenShown);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another document has another editor
	useEffect(
		() => () => cancelAnimationFrame(restoreFrameRef.current),
		[documentId, editor],
	);

	const showInPlace = useCallback((handle: EditorHandle, text: string) => {
		if (isShowing(handle, text)) return;
		const caret = handle.exportCaret();
		handle.seed(text, { programmatic: true });
		handle.importCaret(caret);
	}, []);

	// While the history loads, the editor shows the server's text and takes no
	// typing (ADR-44). The seed below then finds that text already in place.
	// biome-ignore lint/correctness/useExhaustiveDependencies: loadedEditors seeds the editor that just mounted
	useEffect(() => {
		if (!editorReady || openingMarkdown === null) return;
		paneSeededRef.current = false;
		const handle = leaf.mode === "rich" ? richRef.current : cmRef.current;
		if (!handle) return;
		if (filledEditorRef.current === editor) {
			showInPlace(handle, openingMarkdown);
			return;
		}
		filledEditorRef.current = editor;
		handle.seed(openingMarkdown, { programmatic: true });
		restoreView(handle);
	}, [
		editorReady,
		loadedEditors,
		documentId,
		openingMarkdown,
		editor,
		leaf.mode,
		restoreView,
		showInPlace,
	]);

	// A pane is seeded once, when it first shows a document. Whether that landed
	// is the editor's business: it holds the seed until it can show it. From then
	// on the active pane owns the live text, and only useDocumentSync and the
	// history hook replace it (D11). Any OTHER pane bound to the same document
	// follows the projection, but only while the primary pane shows that same
	// text: an older one never lands, and a skipped one is tried again.
	// biome-ignore lint/correctness/useExhaustiveDependencies: loadedEditors seeds the editor that just mounted
	useEffect(() => {
		// Null means the history hook has not decided what this document shows yet
		// (ADR-19 V2). Seeding raw documents.markdown here is exactly how an
		// unstamped legacy body used to reach the editor.
		if (!editorReady || !documentId || !sync || sync.markdown === null) return;
		if (leaf.mode === "preview") {
			filledEditorRef.current = null;
			return;
		}
		const handle = leaf.mode === "rich" ? richRef.current : cmRef.current;
		if (!handle) return;

		const isFilled = filledEditorRef.current === editor;
		if (paneSeededRef.current && isFilled) {
			if (followProjectionRef.current()) return;
			let timer: ReturnType<typeof setTimeout>;
			const stop = () => {
				clearTimeout(timer);
				window.removeEventListener(EDITOR_CHANGE_EVENT, followAfterEdit);
				window.removeEventListener("focusout", followSoon);
			};
			const followSoon = () => {
				clearTimeout(timer);
				timer = setTimeout(() => {
					if (followProjectionRef.current()) stop();
				}, CATCH_UP_DELAY_MS);
			};
			const followAfterEdit = (event: Event) => {
				if (!(event instanceof CustomEvent)) return;
				if (event.detail.documentId === documentId) followSoon();
			};
			window.addEventListener(EDITOR_CHANGE_EVENT, followAfterEdit);
			window.addEventListener("focusout", followSoon);
			followSoon();
			return stop;
		}

		settledProjectionRef.current = sync.projectionGeneration;
		// A local mode-switch owns the content of a pane that has a snapshot.
		const recorded =
			paneMarkdown ??
			(registry.isShared(documentId) ? recordEverything() : null);
		const text = recorded ?? sync.markdown;
		if (isFilled) showInPlace(handle, text);
		else {
			filledEditorRef.current = editor;
			handle.seed(text, { programmatic: true });
			if (!pendingCaret) restoreView(handle);
		}
		paneSeededRef.current = true;
	}, [
		editorReady,
		loadedEditors,
		documentId,
		sync,
		editor,
		leaf.mode,
		paneMarkdown,
		pendingCaret,
		registry,
		recordEverything,
		restoreView,
		showInPlace,
	]);

	useEffect(() => {
		if (!isActive) return;
		showRecordedRef.current();
		return () => richRef.current?.reportLastEdit?.();
	}, [isActive]);

	// Capture this pane's cursor/scroll when it loses focus so cross-device resume
	// can restore a recent caret position (blueprint 09 §4.2 — recent is enough).
	const savePlace = () => {
		if (leaf.mode === "preview" || isOpening) return;
		const isRich = leaf.mode === "rich";
		const isShown = isRich
			? richRef.current?.getPmView()
			: cmRef.current?.getCmView();
		const handle = isRich ? richRef.current : cmRef.current;
		if (!isShown || !handle) return;
		const { anchor, head } = handle.exportCaret();
		const scroller = scrollerOf(handle.getRootElement());
		const scrollTop = scroller
			? scroller.scrollTop / (scroller.scrollHeight - scroller.clientHeight)
			: 0;
		actions.setPaneViewState(leaf.paneId, {
			selection: { anchor, head },
			scrollTop: Math.min(1, Math.max(0, scrollTop)),
		});
	};
	const editorAreaRef = useRef<HTMLDivElement>(null);
	const savePlaceRef = useRef(savePlace);
	savePlaceRef.current = savePlace;
	useEffect(() => {
		const onPageHide = () => {
			if (editorAreaRef.current?.contains(document.activeElement))
				flushSync(() => savePlaceRef.current());
		};
		window.addEventListener("pagehide", onPageHide);
		return () => window.removeEventListener("pagehide", onPageHide);
	}, []);

	const lastModeRef = useRef<Mode | null>(null);
	const waitingModeRef = useRef<Mode | null>(null);
	const isSearchWaitingRef = useRef(false);

	useEffect(() => {
		if (!documentId || loading || isOpening) return;

		const previousMode = lastModeRef.current;
		if (previousMode === leaf.mode && !pendingCaret) return;

		if (leaf.mode === "preview") {
			lastModeRef.current = leaf.mode;
			return;
		}

		let cancelled = false;
		const run = (): boolean => {
			if (cancelled) return true;
			const handle = leaf.mode === "rich" ? richRef.current : cmRef.current;
			if (!handle) return false;
			if (previousMode && handle === richRef.current && !handle.getPmView())
				return false;

			if (pendingCaret) {
				handle.importMarkdownCaret?.(
					pendingCaret.markdown,
					pendingCaret.offset,
				);
				setLeftCaret(null);
			}

			if (isActiveRef.current) focusEditor(handle, () => isActiveRef.current);
			lastModeRef.current = leaf.mode;
			if (isSearchWaitingRef.current && leaf.mode !== "rich") {
				isSearchWaitingRef.current = false;
				requestAnimationFrame(() => {
					if (isActiveRef.current) cmRef.current?.openSearch();
				});
			}
			return true;
		};

		if (run()) return;
		const interval = window.setInterval(() => {
			if (run()) window.clearInterval(interval);
		}, 16);
		return () => {
			cancelled = true;
			window.clearInterval(interval);
		};
	}, [documentId, loading, isOpening, leaf.mode, pendingCaret]);

	const switchModeRef = useRef((_to: Mode) => {});
	const switchMode = useCallback(
		(to: Mode) => {
			waitingModeRef.current = null;
			isSearchWaitingRef.current = false;
			if (to === leaf.mode) return;
			const incoming = editorForMode(to);
			if (!incoming.get()) {
				waitingModeRef.current = to;
				incoming.load().then(
					() => {
						if (waitingModeRef.current !== to) return;
						const isSearchWaiting = isSearchWaitingRef.current;
						switchModeRef.current(to);
						isSearchWaitingRef.current = isSearchWaiting;
					},
					() => {
						if (waitingModeRef.current !== to) return;
						waitingModeRef.current = null;
						isSearchWaitingRef.current = false;
						toast(
							"That view did not load. Check your connection, then try again. If that doesn't work, reload the page.",
							"error",
						);
					},
				);
				return;
			}
			const outgoing = getEditorHandle();
			if (!outgoing) {
				actions.setPaneMode(leaf.paneId, to);
				return;
			}
			// Mode switch is a structural boundary — commit the pending undo node.
			const saved = recordEverything() ?? markdown;
			const live = outgoing.getCanonicalMarkdown();
			const isUntouched =
				outgoing.isEdited?.() === false && isShowing(outgoing, saved);
			const liveMarkdown = outgoing.readOnly || isUntouched ? saved : live;
			setPaneSnapshot({
				markdown: liveMarkdown,
				basisGeneration: sync?.projectionGeneration ?? "",
			});
			const isShown = lastModeRef.current === leaf.mode;
			if (leaf.mode !== "preview" && isShown && incoming !== editor) {
				setLeftCaret({
					documentId,
					markdown: live,
					offset: outgoing.getMarkdownCaret?.() ?? outgoing.exportCaret().head,
				});
			}
			actions.setPaneMode(leaf.paneId, to);
			if (!outgoing.readOnly) void sync?.flushMarkdown();
		},
		[
			actions,
			documentId,
			editor,
			getEditorHandle,
			leaf.mode,
			leaf.paneId,
			markdown,
			recordEverything,
			sync,
		],
	);

	switchModeRef.current = switchMode;
	useEffect(
		() => () => {
			waitingModeRef.current = null;
		},
		[],
	);

	const isWaitingForEditor = !editor.get();
	useEffect(() => {
		if (!documentId || isWaitingForEditor) return;
		return whenIdle(() => {
			void loadEditors();
			void Promise.allSettled([
				proseAnalysis.load(),
				writingChecks.load(),
				exportHtml.load(),
			]);
		});
	}, [documentId, isWaitingForEditor]);

	useEffect(() => {
		if (!isActive) return;
		const onModeShortcut = (event: CustomEvent<{ mode: Mode }>) => {
			switchMode(event.detail.mode);
		};
		window.addEventListener(SWITCH_MODE_EVENT, onModeShortcut as EventListener);
		return () =>
			window.removeEventListener(
				SWITCH_MODE_EVENT,
				onModeShortcut as EventListener,
			);
	}, [isActive, switchMode]);

	// Find/replace lives in the CodeMirror-backed lenses (raw/vim). The rich lens
	// routes to raw first (in studio-shell); preview falls through to native find.
	useEffect(() => {
		if (!isActive) return;
		const onSearch = () => {
			const mode = waitingModeRef.current ?? leaf.mode;
			if (mode !== "raw" && mode !== "vim") return;
			if (mode === leaf.mode && cmRef.current) cmRef.current.openSearch();
			else isSearchWaitingRef.current = true;
		};
		window.addEventListener(SEARCH_EVENT, onSearch as EventListener);
		return () =>
			window.removeEventListener(SEARCH_EVENT, onSearch as EventListener);
	}, [isActive, leaf.mode]);

	// Formatting commands (top toolbar + floating selection bar) target the active
	// pane's current editor; the preview handle's runFormat is a harmless no-op.
	useEffect(() => {
		if (!isActive) return;
		const onFormat = (event: CustomEvent<FormatEventDetail>) => {
			getEditorHandle()?.runFormat(event.detail.command, {
				href: event.detail.href,
			});
		};
		window.addEventListener(FORMAT_EVENT, onFormat as EventListener);
		return () =>
			window.removeEventListener(FORMAT_EVENT, onFormat as EventListener);
	}, [isActive, getEditorHandle]);

	useEffect(() => {
		if (!isActive || isOpening || leaf.mode === "preview") return;
		const onSetLanguage = (event: CustomEvent<{ lang: string }>) => {
			const lang = event.detail.lang;
			if (leaf.mode === "rich") {
				const next = { ...headerMetaRef.current, lang };
				setHeaderMeta(next);
				richRef.current?.setMeta(next);
				return;
			}
			const view = cmRef.current?.getCmView();
			if (!view || view.state.readOnly) return;
			const source = view.state.doc.toString();
			const { meta, frontmatter, body } = splitFrontmatter(source);
			const updated = composeFrontmatter({ ...meta, lang }, body, frontmatter);
			if (updated === source) return;
			const nextPrefixLen = updated.length - body.length;
			const nextPrefix = updated.slice(0, nextPrefixLen);
			const sel = view.state.selection.main;
			const delta = nextPrefixLen - frontmatter.length;
			const mapPos = (pos: number) =>
				pos >= frontmatter.length ? Math.max(0, pos + delta) : nextPrefixLen;
			view.dispatch({
				changes: { from: 0, to: frontmatter.length, insert: nextPrefix },
				selection: { anchor: mapPos(sel.anchor), head: mapPos(sel.head) },
			});
		};
		window.addEventListener(
			SET_DOCUMENT_LANGUAGE_EVENT,
			onSetLanguage as EventListener,
		);
		return () =>
			window.removeEventListener(
				SET_DOCUMENT_LANGUAGE_EVENT,
				onSetLanguage as EventListener,
			);
	}, [isActive, isOpening, leaf.mode]);

	const focusPreview = useCallback(() => {
		previewRef.current?.querySelector("article")?.focus(FOCUS_WITHOUT_RING);
	}, []);

	const isActiveRef = useRef(isActive);
	isActiveRef.current = isActive;
	useEffect(() => {
		if (leaf.mode === "preview" && PreviewPane && isActiveRef.current)
			focusPreview();
	}, [leaf.mode, PreviewPane, focusPreview]);

	const focusedDocumentRef = useRef<typeof documentId>(null);
	useEffect(() => {
		if (!documentId || !isActive) {
			focusedDocumentRef.current = documentId;
			return;
		}
		if (loading || isOpening) return;
		if (focusedDocumentRef.current === documentId) return;

		const run = (): boolean => {
			const focused = document.activeElement;
			if (focused?.closest('[role="dialog"]')) return false;
			if (!isTextFieldOutside(focused, editorAreaRef.current)) {
				const isPreviewing = leaf.mode === "preview";
				const handle = leaf.mode === "rich" ? richRef.current : cmRef.current;
				if (isPreviewing) {
					if (!previewRef.current?.querySelector("article")) return false;
					focusPreview();
				} else {
					if (!handle) return false;
					if (handle === richRef.current && !handle.getPmView()) return false;
					focusEditor(handle, () => isActiveRef.current);
				}
			}
			focusedDocumentRef.current = documentId;
			return true;
		};

		if (run()) return;
		const interval = window.setInterval(() => {
			if (run()) window.clearInterval(interval);
		}, 16);
		return () => window.clearInterval(interval);
	}, [documentId, loading, isOpening, isActive, leaf.mode, focusPreview]);

	// Writing is primary: any chrome interaction hands focus back to the editor.
	useEffect(() => {
		if (!isActive) return;
		const onFocusEditor = () => {
			if (leaf.mode === "preview") {
				focusPreview();
				requestAnimationFrame(() => {
					if (isActiveRef.current) focusPreview();
				});
				return;
			}
			const handle = leaf.mode === "rich" ? richRef.current : cmRef.current;
			if (handle) focusEditor(handle, () => isActiveRef.current);
		};
		window.addEventListener(FOCUS_EDITOR_EVENT, onFocusEditor);
		return () => window.removeEventListener(FOCUS_EDITOR_EVENT, onFocusEditor);
	}, [isActive, leaf.mode, focusPreview]);

	// Keyboard pane navigation moves editor focus into the now-active pane.
	useEffect(() => {
		const onFocusPane = (event: CustomEvent<{ paneId: string }>) => {
			if (event.detail.paneId !== leaf.paneId) return;
			if (leaf.mode === "preview") {
				focusPreview();
				return;
			}
			const handle = leaf.mode === "rich" ? richRef.current : cmRef.current;
			handle?.focus();
		};
		window.addEventListener(FOCUS_PANE_EVENT, onFocusPane as EventListener);
		return () =>
			window.removeEventListener(
				FOCUS_PANE_EVENT,
				onFocusPane as EventListener,
			);
	}, [leaf.paneId, leaf.mode, focusPreview]);

	if (!documentId) {
		return (
			<EmptyPaneBound
				leaf={leaf}
				onOpenSwitcher={onOpenSwitcher}
				onCreate={onCreate}
			/>
		);
	}

	const surfaceClass =
		"recto-editor-body h-full min-h-0 overflow-auto bg-[var(--color-bg-surface)]";

	const paneClass = (active: boolean) =>
		cn(
			"absolute inset-0 overflow-auto transition-opacity duration-[var(--motion-fast)] ease-[var(--ease-out)] motion-reduce:transition-none",
			active
				? "pointer-events-auto z-10 opacity-100"
				: "pointer-events-none z-0 opacity-0",
		);

	const isCode = leaf.mode === "raw" || leaf.mode === "vim";
	const isPreview = leaf.mode === "preview";
	if (isPreview) {
		shownPreviewRef.current = {
			documentId,
			markdown: readerMarkdown(
				markdown,
				ghostRangesFor(markdown, getDocumentHistory(documentId)),
			),
		};
	}
	const hasPreview =
		isPreview ||
		(shownPreviewRef.current.markdown !== "" &&
			shownPreviewRef.current.documentId === documentId);
	const isRichOverlayShown =
		leaf.mode === "rich" &&
		Boolean(initialRichMarkdown) &&
		richReadyDocId !== documentId;

	return (
		<PaneShell
			paneId={leaf.paneId}
			title={title}
			mode={leaf.mode}
			vimSubMode={vimSubMode}
			isActive={isActive}
			onFocus={onFocus}
			canClose={canClose}
			onClose={onClose}
			notice={
				<>
					<ShareEndedNotice hasEnded={sync?.share?.hasEnded ?? false} />
					<DraftConflictNotice
						conflict={sync?.draftConflict ?? null}
						onCompare={(nodeId) => {
							if (!documentId) return;
							onFocus();
							onCompareDraft(documentId, nodeId);
						}}
						onDismiss={() => {
							sync?.dismissDraftConflict();
							onFocus();
							dispatchFocusEditor();
						}}
					/>
				</>
			}
		>
			{loading && sync?.retryOpen ? (
				<LoadFailed
					title="This document did not open"
					onRetry={sync.retryOpen}
				/>
			) : loading ? (
				initialRichMarkdown ? (
					<div className="relative h-full min-h-[30vh]">
						<InitialRichProse markdown={initialRichMarkdown} lang={langTag} />
						<OpeningNotice isActive={isActive} onRetry={null} />
					</div>
				) : (
					<EditorSkeleton />
				)
			) : (
				// biome-ignore lint/a11y/noStaticElementInteractions: only listens for focus leaving the editor
				<div
					ref={editorAreaRef}
					className="relative h-full min-h-[30vh]"
					onBlur={savePlace}
				>
					<div
						className={paneClass(leaf.mode === "rich")}
						inert={leaf.mode !== "rich"}
					>
						{MilkdownEditor ? (
							<div
								lang={langTag}
								className="recto-editor-body recto-rich-pane relative h-full min-h-0 overflow-auto bg-[var(--color-bg-surface)]"
							>
								<DocumentHeader
									meta={headerMeta}
									onChange={handleMetaChange}
									readOnly={isOpening || isRichOverlayShown}
									onEnterBody={() => richRef.current?.focus()}
								/>
								<div className="contents" spellCheck={needsBrowserSpelling}>
									<MilkdownEditor
										key={documentId}
										ref={richRef}
										bridgeSession={
											leaf.mode === "rich" && !isOpening ? bridgeSession : null
										}
										onChange={
											leaf.mode === "rich" ? handleRichChange : undefined
										}
										onMeta={handleEditorMeta}
										onReady={handleRichReady}
										typewriter={typewriterEffective}
										focusDim={focusDim}
										focusDimScope={focusDimScope}
										focusBlur={focusBlur}
										smartPaste={smartPaste}
										onUploadImage={isOpening ? undefined : handleRichImage}
										readOnly={isOpening}
										className="milkdown"
									/>
								</div>
								{isRichOverlayShown && initialRichMarkdown && (
									<InitialRichProse
										markdown={initialRichMarkdown}
										lang={langTag}
										decorative
										className="pointer-events-auto absolute inset-0 z-10"
									/>
								)}
							</div>
						) : (
							leaf.mode === "rich" && (
								<EditorLoading
									load={richEditor.load}
									fallback={
										initialRichMarkdown ? (
											<div className="relative h-full min-h-[30vh]">
												<InitialRichProse
													markdown={initialRichMarkdown}
													lang={langTag}
												/>
												{!isOpening && (
													<OpeningNotice isActive={isActive} onRetry={null} />
												)}
											</div>
										) : undefined
									}
								/>
							)
						)}
					</div>
					<div className={paneClass(isCode)} inert={!isCode}>
						{CodeMirrorEditor ? (
							<CodeMirrorEditor
								key={documentId}
								ref={cmRef}
								vimEnabled={leaf.mode === "vim"}
								bridgeSession={isCode && !isOpening ? bridgeSession : null}
								onChange={isCode ? handleCodeChange : undefined}
								onVimModeChange={setVimSubMode}
								spellcheck={needsBrowserSpelling}
								lang={langTag}
								smartPaste={smartPaste}
								typewriter={typewriterEffective}
								focusDim={focusDim}
								focusDimScope={focusDimScope}
								focusBlur={focusBlur}
								onUploadImage={isOpening ? undefined : handleCodeImage}
								readOnly={isOpening}
								className={`codemirror ${surfaceClass} font-[family-name:var(--font-mono)] text-[length:var(--text-body)]`}
							/>
						) : (
							isCode && <EditorLoading load={codeEditor.load} />
						)}
					</div>
					<div
						ref={previewRef}
						className={paneClass(isPreview)}
						inert={!isPreview}
					>
						{hasPreview && PreviewPane && (
							<PreviewPane
								markdown={shownPreviewRef.current.markdown}
								fallbackTitle={title}
								className={`recto-preview ${surfaceClass} text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-ink-primary)]`}
							/>
						)}
						{isPreview && !PreviewPane && (
							<EditorLoading load={previewPane.load} />
						)}
					</div>
					{(isOpening || (Boolean(MilkdownEditor) && isRichOverlayShown)) && (
						<OpeningNotice
							isActive={isActive}
							onRetry={isOpening ? sync.retryOpen : null}
						/>
					)}
				</div>
			)}
		</PaneShell>
	);
}
