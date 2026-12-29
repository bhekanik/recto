"use client";

import { useAuth, useClerk } from "@clerk/nextjs";
import { useAction, useConvexAuth, useMutation } from "convex/react";
import {
	ChevronsUpDown,
	Command as CommandIcon,
	GitBranch,
	PanelRight,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AccountMenu } from "@/components/account-menu";
import { AskHost } from "@/components/ask-host";
import type { Unavailable } from "@/components/command-palette";
import { EmptyState } from "@/components/empty-state";
import { FlagNote } from "@/components/flags/flag-note";
import { MacAppNudge } from "@/components/handoff/mac-app-nudge";
import type { HistoryView } from "@/components/history/history-panel";
import { LazyDialog } from "@/components/lazy-dialog";
import { OpeningPage } from "@/components/opening-page";
import { ShareMenu } from "@/components/share-menu";
import { SidePanelOpening } from "@/components/side-panel-opening";
import type { StudioToolsApi } from "@/components/studio-tools-bridge";
import { SyncStatusBar } from "@/components/sync/sync-status-bar";
import { Toaster } from "@/components/toaster";
import { TopFormatToolbar } from "@/components/top-format-toolbar";
import { Button } from "@/components/ui/button";
import { StatusDisplay, ViewMenu } from "@/components/view-menu";
import { EditorLoading } from "@/components/workspace/editor-loading";
import { OpeningDocument } from "@/components/workspace/opening-document";
import { RenderPaneNode } from "@/components/workspace/render-pane-node";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ASSIST_FOCUS_ID, showsInDraft } from "@/lib/ai/assist";
import {
	ASSIST_KEY_NEEDED_EVENT,
	explainAiError,
} from "@/lib/ai/explain-error";
import { AI_TRANSFORM_SUMMON_EVENT, assistFlag } from "@/lib/ai/summon";
import { dispatchOpenSearch } from "@/lib/editor/codemirror";
import { editorForMode } from "@/lib/editor/load";
import {
	dispatchSetDocumentLanguage,
	EDITOR_CHANGE_EVENT,
	EMAIL_FIELDS_EVENT,
	HISTORY_REDO_EVENT,
	HISTORY_UNDO_EVENT,
} from "@/lib/events";
import type { ExportSource } from "@/lib/export";
import {
	isDocumentListLink,
	isMacOSPlatform,
	macAppDocumentURL,
} from "@/lib/handoff/document-link";
import { openInMacApp } from "@/lib/handoff/mac-app";
import { useDocumentDeepLink } from "@/lib/handoff/use-document-deep-link";
import { saveVersion } from "@/lib/history/save-version";
import {
	type ActionId,
	type ActionState,
	withShortcut,
} from "@/lib/keyboard/actions";
import {
	createAppShortcutHandler,
	dispatchFocusEditor,
	dispatchModeSwitch,
	resolveModeAction,
} from "@/lib/keyboard/app-shortcuts";
import { useLiveQuery } from "@/lib/live-query/use-live-query";
import { useLazyModule } from "@/lib/loading/lazy-module";
import { whenIdle } from "@/lib/loading/when-idle";
import { readingTimeMinutes, splitFrontmatter } from "@/lib/markdown";
import { headingsWithFlags } from "@/lib/outline/flagged-headings";
import { useOverflowNotes } from "@/lib/overflow/use-overflow-notes";
import {
	openNextIssue,
	suggestionCount,
	useActiveCheck,
} from "@/lib/proofing/active-check";
import { writingCheckUi } from "@/lib/proofing/load";
import { forgetAccount } from "@/lib/studio/account-data";
import { createActionMap } from "@/lib/studio/action-map";
import { latestDocumentId } from "@/lib/studio/latest-document";
import {
	loadStudioUi,
	studioDialogs,
	studioPanels,
	studioTools,
} from "@/lib/studio/load";
import { StudioSettingsProvider } from "@/lib/studio/settings-context";
import { SIDE_TOOLS, type SideTool } from "@/lib/studio/settings-schema";
import { useCommentHighlights } from "@/lib/studio/use-comment-highlights";
import { useDocumentActions } from "@/lib/studio/use-document-actions";
import { useDocumentSharing } from "@/lib/studio/use-document-sharing";
import { useFlags } from "@/lib/studio/use-flags";
import { useIsMobile } from "@/lib/studio/use-is-mobile";
import { useOutline } from "@/lib/studio/use-outline";
import { useQuietChrome } from "@/lib/studio/use-quiet-chrome";
import { useResolvedAppearance } from "@/lib/studio/use-resolved-appearance";
import { useStudioSettings } from "@/lib/studio/use-studio-settings";
import { useWritingStats } from "@/lib/studio/use-writing-stats";
import { useZenMode } from "@/lib/studio/use-zen-mode";
import { toast } from "@/lib/ui/toast";
import { cn } from "@/lib/utils";
import { countPanes, findLeaf } from "@/lib/workspace/queries";
import {
	getActiveLeaf,
	useDocumentHistoryFor,
	useWorkspace,
	WorkspaceProvider,
} from "@/lib/workspace/workspace-context";
import type { ReviewPass, TrimTarget } from "@/lib/writing/lab";
import { assistResults } from "@/lib/writing/load";
import { readerMarkdown } from "@/lib/writing/reader";
import { ghostRangesFor } from "@/lib/writing/state";

const OWNER_ACTIONS: ReadonlySet<ActionId> = new Set([
	"rename-document",
	"delete-document",
	"checkpoint",
	"undo-tree",
	"version-history",
	"manage-sharing",
	"toggle-overflow",
	"stash-in-overflow",
	"ghost",
	"alternatives",
	"edit-email-fields",
]);

const DOCUMENT_ACTIONS: ReadonlySet<ActionId> = new Set([
	"mode-rich",
	"mode-raw",
	"mode-vim",
	"mode-preview",
	"go-to-heading",
	"toggle-outline",
	"undo",
	"redo",
	"add-flag",
	"toggle-notes",
	"toggle-notes-pin",
	"writing-check",
	"next-issue",
	"copy-rich",
	"copy-markdown",
	"export-md",
	"export-html",
	"export-docx",
	"find-replace",
	"toggle-email-preview",
	"set-goal",
]);

const NEEDS_DOCUMENT: Unavailable = { reason: "No document is open." };
const NEEDS_OWNER: Unavailable = {
	reason: "Only the person who owns this document can do that.",
};
const NEEDS_SHARE: Unavailable = {
	reason: "This document is no longer shared with you.",
};
const SHARING_UNKNOWN: Unavailable = {
	reason: "Recto is still checking who can see this document.",
};
const CONSENT_UNKNOWN: Unavailable = {
	reason: "Recto is still checking if Assist can be used.",
};
const NEEDS_MAC: Unavailable = { reason: "It needs a Mac." };

function StudioWorkspace() {
	const {
		workspace,
		actions,
		registry,
		loading,
		documentSwitcherOpen,
		setDocumentSwitcherOpen,
		getDocumentSync,
	} = useWorkspace();

	const { data: documents, error: documentsError } = useLiveQuery(
		api.documents.list,
		{},
	);
	const { data: sharedWithMe } = useLiveQuery(api.review.listSharedWithMe, {});
	const activeLeaf = workspace ? getActiveLeaf(workspace) : null;
	const documentActions = useDocumentActions(
		activeLeaf?.mode === "rich" || activeLeaf?.mode === "raw",
	);
	const {
		create: createDocument,
		creating,
		rename: renameDocument,
		remove: removeDocument,
	} = documentActions;

	const settings = useStudioSettings();
	const isMobile = useIsMobile();
	// Writes the `dark` class on <html>; the layout's blocking script already set
	// it before the first paint, this keeps it honest when the setting changes.
	const resolvedAppearance = useResolvedAppearance(settings.appearance);
	const darkPalettes = resolvedAppearance === "dark";

	// Apply the palette to <html> (not just the shell div) so it also reaches
	// portalled overlays — command palette, switcher, dialogs — and the body
	// atmosphere wash, all of which mount outside the shell subtree.
	useEffect(() => {
		document.documentElement.dataset.theme = settings.theme;
	}, [settings.theme]);

	const [commandOpen, setCommandOpen] = useState(false);
	const [commandScope, setCommandScope] = useState<"all" | "headings">("all");
	const [commandQuery, setCommandQuery] = useState("");
	const openPalette = useCallback(
		(scope: "all" | "headings" = "all", query = "") => {
			setCommandScope(scope);
			setCommandQuery(query);
			setCommandOpen(true);
		},
		[],
	);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const [statusVisible, setStatusVisible] = useState(true);
	const { check: activeCheck } = useActiveCheck();
	const checksOn = settings.spellcheck || settings.lint;
	const checkUi = useLazyModule(writingCheckUi);
	useEffect(() => {
		if (!checksOn) return;
		writingCheckUi.load().catch((error: unknown) => {
			console.warn("The writing check did not load", error);
		});
	}, [checksOn]);

	// Zen mode: hide all chrome but the canvas; reveal on mouse move, re-hide on
	// idle (and stay revealed while the pointer is over the chrome). Also takes
	// the page fullscreen; leaving fullscreen leaves zen.
	const { zen, setZen, chromeRevealed, chromeHoverProps } = useZenMode();

	const activeMode = activeLeaf?.mode ?? "rich";
	// Zen already hides the chrome, and there is no typing in Preview.
	const quiet = useQuietChrome(
		settings.quietChrome && !zen && activeMode !== "preview",
	);
	// Live mirror of the active lens for the (stable) shortcut handler, so the
	// find chord can fall through to native page find in the read-only preview
	// lens without re-subscribing the keydown listener on every mode switch.
	const activeModeRef = useRef(activeMode);
	activeModeRef.current = activeMode;
	// Live mirror of the mobile breakpoint for the (stable) shortcut handler, so the
	// split chord can mobile-gate exactly like the palette without re-subscribing the
	// keydown listener every time the viewport crosses the breakpoint.
	const isMobileRef = useRef(isMobile);
	isMobileRef.current = isMobile;
	const activeDocId = activeLeaf?.documentId ?? null;
	const panels = useLazyModule(studioPanels);
	const toolsModule = useLazyModule(studioTools);
	const activeEditor = useLazyModule<unknown>(editorForMode(activeMode));
	useEffect(() => {
		if (!activeLeaf?.documentId) return;
		void editorForMode(activeLeaf.mode)
			.load()
			.catch(() => {});
	}, [activeLeaf?.documentId, activeLeaf?.mode]);
	const isOpeningEditor = loading || (activeDocId !== null && !activeEditor);
	useEffect(() => {
		if (isOpeningEditor) return;
		return whenIdle(() => void loadStudioUi());
	}, [isOpeningEditor]);
	const isMac = isMacOSPlatform();
	const canOpenInMacApp = isMac && activeDocId !== null;

	const linkSettled = useDocumentDeepLink({
		enabled: !loading && workspace !== null,
		documents,
		canOpenUnlisted: documentsError !== null,
		activePaneId: workspace?.activePaneId,
		setPaneDocument: (paneId, documentId) => {
			actions.setPaneDocument(paneId, documentId, "automatic");
		},
	});
	const [isAtList, setIsAtList] = useState(isDocumentListLink);
	useEffect(() => {
		if (loading || !isAtList) return;
		if (activeDocId) setIsAtList(false);
		else setDocumentSwitcherOpen(true);
	}, [loading, isAtList, activeDocId, setDocumentSwitcherOpen]);
	const activeSync = activeDocId ? getDocumentSync(activeDocId) : null;
	const hasShareEnded = activeSync?.share?.hasEnded ?? false;
	const ownedDocument = documents?.find((d) => d._id === activeDocId);
	const allDocuments = useMemo(
		() => documents && [...documents, ...(sharedWithMe ?? [])],
		[documents, sharedWithMe],
	);
	const activeTitle =
		(ownedDocument ?? sharedWithMe?.find((d) => d._id === activeDocId))
			?.title ??
		activeSync?.share?.title ??
		"Untitled";

	const activePaneId = workspace?.activePaneId;
	const fallbackDocumentId =
		documents &&
		(latestDocumentId(documents) ?? latestDocumentId(sharedWithMe));
	const { setPaneDocument } = actions;
	useEffect(() => {
		if (!linkSettled || isAtList || creating || activeDocId || !activePaneId)
			return;
		if (!fallbackDocumentId) return;
		setPaneDocument(activePaneId, fallbackDocumentId, "automatic");
		dispatchFocusEditor();
	}, [
		linkSettled,
		isAtList,
		creating,
		activeDocId,
		activePaneId,
		fallbackDocumentId,
		setPaneDocument,
	]);
	const activeWordCount = activeSync?.wordCount ?? 0;

	// Is the active document shared (owner has invited reviewers) OR shared-with-me?
	// While true, AI is forced OFF for everyone (plan 010 cross-cutting rule): a
	// reviewer must never trigger the owner's spend and AI must not muddy the
	// suggestion/branch flow mid-review. It is also off until the answer is known.
	// The owner can manage sharing; a grantee cannot. Comments (plan 010 Phase B)
	// need at least commenter access: the owner always has it, and any share role
	// is ≥ commenter.
	const {
		isUnknown: isSharingUnknown,
		isShared: activeDocShared,
		isOwned: activeDocIsOwned,
		canComment,
		canAssist,
		retry: retrySharing,
	} = useDocumentSharing({
		documentId: activeDocId,
		isListedAsOwned: ownedDocument !== undefined,
		hasShareEnded,
	});
	const {
		data: aiConsent,
		error: consentError,
		retry: retryConsent,
	} = useLiveQuery(api.ai.consent.get, {});
	const acceptAiConsent = useMutation(api.ai.consent.accept);
	const [aiConsentOpen, setAiConsentOpen] = useState(false);
	const [assistKeyOpen, setAssistKeyOpen] = useState(false);
	const resolveAssistKey = useAction(api.ai.credentials.source);
	const askForAssistKey = useCallback(() => {
		resolveAssistKey({}).catch(explainAiError);
	}, [resolveAssistKey]);
	useEffect(() => {
		const openKeyDialog = () => setAssistKeyOpen(true);
		window.addEventListener(ASSIST_KEY_NEEDED_EVENT, openKeyDialog);
		return () =>
			window.removeEventListener(ASSIST_KEY_NEEDED_EVENT, openKeyDialog);
	}, []);
	const [aiConsentBusy, setAiConsentBusy] = useState(false);
	const [aiConsentError, setAiConsentError] = useState<string | null>(null);
	const isConsentUnknown = settings.aiEnabled && aiConsent === undefined;
	const hasCurrentAiConsent =
		aiConsent?.acceptedAt !== null && aiConsent !== undefined;
	const effectiveAiEnabled =
		settings.aiEnabled && hasCurrentAiConsent && canAssist;
	const { data: assistKey } = useLiveQuery(
		api.ai.credentials.status,
		effectiveAiEnabled ? {} : "skip",
	);
	const savedKeyLast4 =
		assistKey && (assistKey.configured ? assistKey.last4 : null);
	const toggleAiEnabled = useCallback(() => {
		if (settings.aiEnabled) {
			settings.setAiEnabled(false);
			return;
		}
		if (hasCurrentAiConsent) {
			settings.setAiEnabled(true);
			askForAssistKey();
			return;
		}
		setAiConsentOpen(true);
	}, [askForAssistKey, hasCurrentAiConsent, settings]);
	const handleAcceptAiConsent = useCallback(async () => {
		if (!aiConsent) {
			if (consentError) retryConsent();
			setAiConsentError("Assist was not turned on. Try again.");
			return;
		}
		setAiConsentBusy(true);
		setAiConsentError(null);
		try {
			await acceptAiConsent({ version: aiConsent.version });
			settings.setAiEnabled(true);
			setAiConsentOpen(false);
			askForAssistKey();
		} catch {
			setAiConsentError("Assist was not turned on. Try again.");
		} finally {
			setAiConsentBusy(false);
		}
	}, [
		acceptAiConsent,
		aiConsent,
		askForAssistKey,
		consentError,
		retryConsent,
		settings,
	]);
	const [shareDialogOpen, setShareDialogOpen] = useState(false);
	const [macNudgeOpen, setMacNudgeOpen] = useState(false);
	const closeMacNudge = useCallback(() => setMacNudgeOpen(false), []);

	// Owner review surface (plan 010 Phase C). The owner of the active doc sees
	// open reviewer suggestion branches; a subtle header indicator appears when
	// there are any. `openBranchCount` is owner-only (it throws for a non-owner),
	// so only query it when the active doc is owned.
	const { data: openBranchCount, error: branchesError } = useLiveQuery(
		api.review.openBranchCount,
		activeDocId && activeDocIsOwned ? { documentId: activeDocId } : "skip",
	);
	const hasOpenBranches = (openBranchCount ?? 0) > 0;
	const canReview = activeDocIsOwned && hasOpenBranches;
	const areBranchesUnread = !hasOpenBranches && branchesError !== null;
	const [reviewOpen, setReviewOpen] = useState(false);

	// --- Word goals, session stats, and the cross-device streak (plan 002) ---
	const [goalConfigOpen, setGoalConfigOpen] = useState(false);

	const {
		sessionWords,
		todayWords,
		streakDays,
		goalProgressValue,
		goalTarget,
		goalLabel,
	} = useWritingStats({
		activeDocId,
		countReady:
			activeSync != null &&
			activeSync.markdown !== null &&
			(activeWordCount > 0 || !activeSync.markdown.trim()),
		activeWordCount,
		goalScope: settings.goalScope,
		wordGoalTarget: settings.wordGoalTarget,
		dailyGoalTarget: settings.dailyGoalTarget,
		wordGoalKind: settings.wordGoalKind,
	});

	const activeHistory = useDocumentHistoryFor(activeDocId);
	const activeHistoryRef = useRef(activeHistory);
	activeHistoryRef.current = activeHistory;
	const [historyView, setHistoryView] = useState<HistoryView>("versions");
	const [draftToCompare, setDraftToCompare] = useState<{
		documentId: Id<"documents">;
		nodeId: string;
	} | null>(null);

	const tools = useMemo(
		() =>
			SIDE_TOOLS.filter((id) => {
				if (id === "history" || id === "overflow") return activeDocIsOwned;
				return true;
			}),
		[activeDocIsOwned],
	);
	const sideTool =
		activeDocId && settings.sideTool && tools.includes(settings.sideTool)
			? settings.sideTool
			: activeDocId && settings.notesPinned && !zen && !isMobile
				? "notes"
				: null;
	const { setSideTool, toggleNotesPinned } = settings;
	const lastToolRef = useRef<SideTool>("outline");
	useEffect(() => {
		if (sideTool) lastToolRef.current = sideTool;
	}, [sideTool]);

	useEffect(() => {
		if (isMobile || zen) setSideTool(null);
	}, [isMobile, zen, setSideTool]);

	// Read the live markdown of the active document from its primary handle.
	const getActiveMarkdown = useCallback((): string => {
		if (!activeDocId || !workspace) return "";
		const handle = registry.getPrimaryHandle(
			activeDocId,
			workspace.activePaneId,
		);
		return handle?.getCanonicalMarkdown() ?? activeSync?.markdown ?? "";
	}, [activeDocId, workspace, registry, activeSync]);

	const [pieceLangTick, setPieceLangTick] = useState(0);
	useEffect(() => {
		if (!activeDocId) return;
		const onEdit = (event: Event) => {
			const { detail } = event as CustomEvent<{ documentId?: string }>;
			if (!detail?.documentId || detail.documentId === activeDocId) {
				setPieceLangTick((n) => n + 1);
			}
		};
		window.addEventListener(EDITOR_CHANGE_EVENT, onEdit);
		return () => window.removeEventListener(EDITOR_CHANGE_EVENT, onEdit);
	}, [activeDocId]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: pieceLangTick re-reads frontmatter lang after edits
	const activePieceLanguage = useMemo(
		() => splitFrontmatter(getActiveMarkdown()).meta.lang,
		[getActiveMarkdown, pieceLangTick],
	);

	const getActiveCaretSection = useCallback((): string => {
		if (!activeDocId || !workspace) return "";
		const handle = registry.getPrimaryHandle(
			activeDocId,
			workspace.activePaneId,
		);
		return handle?.getCaretSectionMarkdown?.() ?? getActiveMarkdown();
	}, [activeDocId, workspace, registry, getActiveMarkdown]);

	// --- Comments (plan 010 Phase B) ---------------------------------------
	const openComments = useCallback(
		() => setSideTool("comments"),
		[setSideTool],
	);
	const {
		commentDraft,
		setCommentDraft,
		focusedCommentId,
		setFocusedCommentId,
		jumpToComment,
		summonAddComment,
	} = useCommentHighlights({
		activeDocId,
		workspace,
		registry,
		activeMode,
		canComment,
		getActiveMarkdown,
		syncedMarkdown: activeSync?.markdown ?? "",
		openComments,
	});

	const toolsApiRef = useRef<StudioToolsApi | null>(null);
	const [toolsApi, setToolsApi] = useState<StudioToolsApi | null>(null);
	const activeDocIdRef = useRef<Id<"documents"> | null>(activeDocId);
	activeDocIdRef.current = activeDocId;
	const pendingToolActionsRef = useRef<
		Array<{
			documentId: Id<"documents"> | null;
			needsReviewReady?: boolean;
			run: (api: StudioToolsApi) => void;
		}>
	>([]);
	const loadTools = useCallback((notifyOnFailure = true) => {
		return studioTools.load().catch(() => {
			pendingToolActionsRef.current = [];
			if (notifyOnFailure) {
				toast(
					"Assist tools did not load. Check your connection, then try again.",
					"error",
				);
			}
			return null;
		});
	}, []);
	const handleToolsStateChange = useCallback((api: StudioToolsApi) => {
		setToolsApi(api);
	}, []);
	const withTools = useCallback(
		(
			run: (api: StudioToolsApi) => void,
			options?: { needsReviewReady?: boolean },
		) => {
			const api = toolsApiRef.current;
			if (api && (!options?.needsReviewReady || api.ai.aiReview.ready)) {
				run(api);
				return;
			}
			pendingToolActionsRef.current.push({
				documentId: activeDocIdRef.current,
				needsReviewReady: options?.needsReviewReady,
				run,
			});
			void loadTools(true);
		},
		[loadTools],
	);
	const getActiveController = useCallback(() => activeHistoryRef.current, []);

	const prevActiveDocIdRef = useRef<Id<"documents"> | null>(activeDocId);
	useEffect(() => {
		if (prevActiveDocIdRef.current !== activeDocId) {
			prevActiveDocIdRef.current = activeDocId;
			pendingToolActionsRef.current = [];
		}
	}, [activeDocId]);
	useEffect(
		() => () => {
			pendingToolActionsRef.current = [];
		},
		[],
	);

	useEffect(() => {
		const api = toolsApi;
		if (!api || pendingToolActionsRef.current.length === 0) return;
		const remaining: typeof pendingToolActionsRef.current = [];
		const readyToRun: Array<(loaded: StudioToolsApi) => void> = [];
		for (const item of pendingToolActionsRef.current) {
			if (item.documentId !== activeDocId) continue;
			if (item.needsReviewReady && !api.ai.aiReview.ready) {
				remaining.push(item);
				continue;
			}
			readyToRun.push(item.run);
		}
		pendingToolActionsRef.current = remaining;
		for (const run of readyToRun) run(api);
	}, [toolsApi, activeDocId]);

	useEffect(() => {
		assistFlag.set(effectiveAiEnabled);
	}, [effectiveAiEnabled]);

	useEffect(() => {
		if (toolsApi) return;
		const onSummon = () => {
			withTools((api) => api.ai.summonAiTransform());
		};
		window.addEventListener(AI_TRANSFORM_SUMMON_EVENT, onSummon);
		return () =>
			window.removeEventListener(AI_TRANSFORM_SUMMON_EVENT, onSummon);
	}, [toolsApi, withTools]);

	useEffect(() => {
		if (
			sideTool === "assist" ||
			sideTool === "overflow" ||
			sideTool === "check"
		) {
			void loadTools(sideTool !== "check");
		}
	}, [sideTool, loadTools]);

	const aiTransform = toolsApi?.ai.aiTransform ?? null;
	const aiPopover = toolsApi?.ai.aiPopover ?? {
		open: false,
		selection: null,
	};
	const setAiPopover = useCallback(
		(
			next:
				| { open: boolean; selection: null }
				| ((prev: { open: boolean; selection: null }) => {
						open: boolean;
						selection: null;
				  }),
		) => {
			toolsApiRef.current?.ai.setAiPopover(next as never);
		},
		[],
	);
	const aiReview = toolsApi?.ai.aiReview ?? null;
	const assistView = toolsApi?.ai.assistView ?? "menu";
	const summonAiTransform = useCallback(
		() => withTools((api) => api.ai.summonAiTransform()),
		[withTools],
	);
	const runAiTransform = useCallback(
		(req: Parameters<StudioToolsApi["ai"]["runAiTransform"]>[0]) =>
			withTools((api) => api.ai.runAiTransform(req)),
		[withTools],
	);
	const getSavedMarkdown = useCallback(
		() => toolsApiRef.current?.ai.getSavedMarkdown() ?? getActiveMarkdown(),
		[getActiveMarkdown],
	);
	const handleReindex = useCallback(async () => {
		const api = toolsApiRef.current;
		if (api) {
			await api.ai.handleReindex();
			return;
		}
		withTools((loaded) => void loaded.ai.handleReindex());
	}, [withTools]);
	const openRelatedPassage = useCallback(
		(documentId: Id<"documents">, charStart: number) =>
			withTools((api) => api.ai.openRelatedPassage(documentId, charStart)),
		[withTools],
	);

	const handleCheckpoint = useCallback(() => {
		if (activeHistoryRef.current) void saveVersion(activeHistoryRef.current);
	}, []);

	// Vim u / Ctrl-r route to the model-level undo tree via these events.
	useEffect(() => {
		const onUndo = () => activeHistoryRef.current?.undo();
		const onRedo = () => activeHistoryRef.current?.redo();
		window.addEventListener(HISTORY_UNDO_EVENT, onUndo);
		window.addEventListener(HISTORY_REDO_EVENT, onRedo);
		return () => {
			window.removeEventListener(HISTORY_UNDO_EVENT, onUndo);
			window.removeEventListener(HISTORY_REDO_EVENT, onRedo);
		};
	}, []);

	const handleCreate = useCallback(async () => {
		await createDocument();
		if (activeMode === "vim" || activeMode === "preview") dispatchFocusEditor();
	}, [activeMode, createDocument]);

	const { signOut } = useClerk();
	const { userId } = useAuth();
	const accountRef = useRef(userId);
	if (userId) accountRef.current = userId;
	const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
	const handleSignOut = useCallback(async () => {
		await signOut();
		window.location.href = "/login";
	}, [signOut]);

	/**
	 * After deletion the Clerk user no longer exists, so `signOut` may well
	 * fail — the point of calling it is to clear the local session before
	 * leaving, and failing to do that must not strand the writer in a studio
	 * whose account is gone.
	 */
	const handleAccountDeleted = useCallback(async () => {
		if (accountRef.current) forgetAccount(accountRef.current);
		try {
			await signOut();
		} finally {
			window.location.href = "/login";
		}
	}, [signOut]);

	const getExportSource = useCallback((): ExportSource | null => {
		if (!activeDocId || !workspace) return null;
		const handle = registry.getPrimaryHandle(
			activeDocId,
			workspace.activePaneId,
		);
		const markdown =
			handle?.getCanonicalMarkdown() ?? activeSync?.markdown ?? "";
		const ghosts = ghostRangesFor(markdown, activeHistoryRef.current);
		return ghosts.length === 0
			? { title: activeTitle, markdown }
			: {
					title: activeTitle,
					markdown: readerMarkdown(markdown, ghosts),
					sourceMarkdown: markdown,
				};
	}, [activeDocId, workspace, registry, activeSync, activeTitle]);

	// --- Document outline (plan 005) ---
	const { outline, jumpToHeading } = useOutline({
		activeDocId,
		workspace,
		registry,
		syncedMarkdown: activeSync?.markdown ?? "",
		isShown:
			sideTool === "outline" || (commandOpen && commandScope === "headings"),
	});

	// --- Writing flags: ⌘⇧X drops one, the notes panel lists them ---
	const flagState = useFlags({
		activeDocId,
		workspace,
		registry,
		syncedMarkdown: activeSync?.markdown ?? "",
		isShown: sideTool === "notes" || sideTool === "outline",
	});

	const flaggedHeadings = useMemo(
		() => headingsWithFlags(outline, flagState.flags),
		[outline, flagState.flags],
	);

	// Open in Recto app: the same document, with the caret where it is here.
	const handOffToMac = useCallback(
		async (documentId: Id<"documents">) => {
			const handle = workspace
				? registry.getPrimaryHandle(documentId, workspace.activePaneId)
				: null;
			const markdown = handle?.getCanonicalMarkdown();
			const at = handle?.getMarkdownCaret?.();
			// Land the latest words on the server first, so the Mac opens this
			// text rather than a sync behind it; never hold the handoff long.
			if (markdown !== undefined && activeSync) {
				await Promise.race([
					activeSync.flushMarkdown().catch(() => undefined),
					new Promise((resolve) => window.setTimeout(resolve, 1500)),
				]);
			}
			const caret =
				markdown !== undefined && at !== null && at !== undefined
					? { markdown, at }
					: undefined;
			// Nothing took the link: most likely the app isn't installed yet.
			openInMacApp(macAppDocumentURL(documentId, caret), () =>
				setMacNudgeOpen(true),
			);
		},
		[workspace, registry, activeSync],
	);

	// Find & replace lives in the CodeMirror-backed lenses (raw/vim). Rich does a
	// lossless, instant switch to raw and opens the panel there; preview falls
	// through to the browser's native page find (no panel).
	const openFindReplace = useCallback(() => {
		if (!workspace) return;
		const leaf = findLeaf(workspace.paneTree, workspace.activePaneId);
		const mode = leaf?.mode ?? "rich";
		if (mode === "preview") return; // native browser find handles preview
		if (mode === "rich") {
			dispatchModeSwitch("raw");
			// Open once the raw editor has mounted + seeded (two frames after switch).
			requestAnimationFrame(() => {
				requestAnimationFrame(() => dispatchOpenSearch());
			});
			return;
		}
		dispatchOpenSearch();
	}, [workspace]);

	// The single application action registry (blueprint 13 §7.3.4): one
	// `Record<ActionId, () => void>` that both surfaces call directly — the command
	// palette / menu and the capture-phase keyboard handler.
	// --- Overflow (plan 026) ------------------------------------------------
	const overflowNotes = useOverflowNotes(
		activeDocId && activeDocIsOwned ? activeDocId : null,
	);
	const stashInOverflow = useCallback(() => {
		withTools((api) => void api.overflowMoves.stash());
	}, [withTools]);

	const alternatives = toolsApi?.alternatives ?? null;
	const wordingsOpen =
		activeDocIsOwned && (alternatives?.targets ?? null) !== null;
	const lab = toolsApi?.lab ?? null;
	const canUseLab = effectiveAiEnabled && activeDocIsOwned;
	const resultsUi = useLazyModule(assistResults);
	const isLabBusy = (lab?.busy ?? null) !== null;
	useEffect(() => {
		if (!canUseLab) return;
		assistResults.load().catch((error: unknown) => {
			console.warn("The Assist results did not load", error);
			if (isLabBusy)
				toast(
					"Assist did not load. Check your connection, then try again.",
					"error",
				);
		});
	}, [canUseLab, isLabBusy]);
	const toggleGhost = useCallback(
		() => withTools((api) => api.writingActions.toggleGhost()),
		[withTools],
	);
	const openAlternatives = useCallback(
		() => withTools((api) => api.alternatives.open()),
		[withTools],
	);
	const suggestAlternatives = useCallback(
		() => withTools((api) => api.lab.suggestAtCaret()),
		[withTools],
	);
	const labTrim = useCallback(
		(target: TrimTarget) => withTools((api) => api.lab.trim(target)),
		[withTools],
	);

	const leaveAssist = useCallback(() => {
		const api = toolsApiRef.current;
		if (!api) return;
		if (!api.lab.review?.walk) api.lab.dismissReview();
		if (api.ai.assistView === "review" && api.ai.aiReview.state !== "loading") {
			api.ai.aiReview.reset();
		}
		api.ai.setAssistView("menu");
	}, []);
	const closeSidePanel = useCallback(() => {
		if (sideTool === "assist") leaveAssist();
		if (settings.notesPinned) toggleNotesPinned();
		setSideTool(null);
		setCommentDraft(null);
		setFocusedCommentId(null);
		setDraftToCompare(null);
		dispatchFocusEditor();
	}, [
		sideTool,
		settings.notesPinned,
		toggleNotesPinned,
		leaveAssist,
		setSideTool,
		setCommentDraft,
		setFocusedCommentId,
	]);
	const toggleTool = useCallback(
		(tool: SideTool) => {
			if (sideTool === tool) closeSidePanel();
			else setSideTool(tool);
		},
		[sideTool, closeSidePanel, setSideTool],
	);
	const showWritingCheck = useCallback(() => {
		if (isMobile || zen || !activeDocId) return;
		if (sideTool === "assist") leaveAssist();
		setSideTool("check");
	}, [isMobile, zen, activeDocId, sideTool, leaveAssist, setSideTool]);
	const goToNextIssue = useCallback(() => {
		if (!checksOn) setSideTool("check");
		else if (!openNextIssue()) toast("Nothing to fix here.", "info");
	}, [checksOn, setSideTool]);
	const showHistory = useCallback(
		(view: HistoryView) => {
			if (sideTool === "history" && historyView === view) {
				closeSidePanel();
				return;
			}
			setDraftToCompare(null);
			setHistoryView(view);
			setSideTool("history");
		},
		[sideTool, historyView, closeSidePanel, setSideTool],
	);
	const compareDraft = useCallback(
		(documentId: Id<"documents">, nodeId: string) => {
			setDraftToCompare({ documentId, nodeId });
			setHistoryView("tree");
			setSideTool("history");
		},
		[setSideTool],
	);
	const compareNodeId =
		draftToCompare?.documentId === activeDocId
			? draftToCompare?.nodeId
			: undefined;
	const reviewDraft = useCallback(() => {
		setSideTool("assist");
		withTools(
			(api) => {
				api.lab.dismissReview();
				api.ai.setAssistView("review");
				if (api.ai.aiReview.state !== "loading") void api.ai.aiReview.run();
			},
			{ needsReviewReady: true },
		);
	}, [setSideTool, withTools]);
	const findRelated = useCallback(() => {
		setSideTool("assist");
		withTools((api) => {
			api.lab.dismissReview();
			api.ai.setAssistView("related");
		});
	}, [setSideTool, withTools]);
	const reviewPart = useCallback(
		(pass: ReviewPass) => {
			setSideTool(pass === "metaphors" ? null : "assist");
			withTools((api) => {
				api.ai.setAssistView("menu");
				api.lab.startReview(pass);
			});
		},
		[setSideTool, withTools],
	);
	const emailPreviewOn =
		settings.previewVariant === "email" && activeMode === "preview";
	const { setPreviewVariant } = settings;
	const toggleEmailPreview = useCallback(() => {
		setPreviewVariant(emailPreviewOn ? "rendered" : "email");
		if (!emailPreviewOn) dispatchModeSwitch("preview");
	}, [emailPreviewOn, setPreviewVariant]);
	const editEmailFields = useCallback(() => {
		dispatchModeSwitch("rich");
		requestAnimationFrame(() => {
			requestAnimationFrame(() =>
				window.dispatchEvent(new Event(EMAIL_FIELDS_EVENT)),
			);
		});
	}, []);

	const actionMap = useMemo(
		() =>
			createActionMap({
				settings,
				actions,
				isMobile,
				getActiveMode: () => {
					const leaf = workspace
						? findLeaf(workspace.paneTree, workspace.activePaneId)
						: null;
					return leaf?.mode ?? "rich";
				},
				getController: () => activeHistoryRef.current,
				handleCreate,
				handleCheckpoint,
				handleReindex,
				getExportSource,
				openFindReplace,
				summonAiTransform,
				summonAddComment,
				addFlag: flagState.addFlag,
				goToNextIssue,
				showWritingCheck,
				stashInOverflow,
				toggleGhost,
				openAlternatives,
				suggestAlternatives,
				labReview: reviewPart,
				labTrim,
				effectiveAiEnabled,
				activeDocId,
				activeDocIsOwned,
				canComment,
				goToHeading: () => openPalette("headings"),
				openSwitcher: () => setDocumentSwitcherOpen(true),
				renameDocument: () => {
					if (activeDocId) void renameDocument(activeDocId, activeTitle);
				},
				deleteDocument: () => {
					if (activeDocId) void removeDocument(activeDocId, activeTitle);
				},
				showShortcuts: () => setShortcutsOpen(true),
				toggleTool,
				showHistory,
				reviewDraft,
				findRelated,
				toggleEmailPreview,
				editEmailFields,
				setShareDialogOpen,
				setReviewOpen,
				setStatusVisible,
				setZen,
				setGoalConfigOpen,
				toggleAiEnabled,
				openInMacApp: (documentId) => void handOffToMac(documentId),
			}),
		[
			actions,
			handleCreate,
			handleCheckpoint,
			handleReindex,
			getExportSource,
			openFindReplace,
			workspace,
			settings,
			isMobile,
			summonAiTransform,
			summonAddComment,
			flagState.addFlag,
			goToNextIssue,
			showWritingCheck,
			stashInOverflow,
			toggleGhost,
			openAlternatives,
			suggestAlternatives,
			reviewPart,
			labTrim,
			effectiveAiEnabled,
			activeDocId,
			activeDocIsOwned,
			canComment,
			setZen,
			openPalette,
			setDocumentSwitcherOpen,
			renameDocument,
			removeDocument,
			activeTitle,
			toggleTool,
			showHistory,
			reviewDraft,
			findRelated,
			toggleEmailPreview,
			editEmailFields,
			toggleAiEnabled,
			handOffToMac,
		],
	);

	const paneCount = workspace ? countPanes(workspace.paneTree) : 0;
	const whyUnavailable = useCallback(
		(id: ActionId): Unavailable | null => {
			const noDocument = activeDocId === null ? NEEDS_DOCUMENT : null;
			const needsOwner = isSharingUnknown ? SHARING_UNKNOWN : NEEDS_OWNER;
			const notOwned = noDocument ?? (activeDocIsOwned ? null : needsOwner);
			if (id === "download-mac-app") return isMac ? null : NEEDS_MAC;
			if (id === "open-in-mac-app") return isMac ? noDocument : NEEDS_MAC;
			if (id === "split-v" || id === "split-h") {
				return isMobile
					? { reason: "This screen is too narrow for two documents." }
					: noDocument;
			}
			if (id === "close-pane" || id === "focus-next" || id === "focus-prev") {
				return paneCount > 1
					? null
					: {
							reason: "Only one document is on screen.",
							fix: { id: "split-v" },
						};
			}
			if (id === "review-surface") {
				if (notOwned) return notOwned;
				if (areBranchesUnread) {
					return {
						reason: "The suggestions did not load. Recto is trying again.",
					};
				}
				return canReview
					? null
					: { reason: "No one has suggested changes to this document." };
			}
			if (id === "add-comment" || id === "toggle-comments") {
				if (noDocument) return noDocument;
				if (hasShareEnded) return NEEDS_SHARE;
				return canComment ? null : needsOwner;
			}
			if (id === "toggle-assist") return noDocument;
			const shared = activeDocShared
				? {
						reason: "Assist is off while this document is shared.",
						fix: { id: "manage-sharing" as const, label: "Stop sharing…" },
					}
				: null;
			const unknownConsent = isConsentUnknown ? CONSENT_UNKNOWN : null;
			if (id === "toggle-ai") return shared ?? unknownConsent;
			if (id.startsWith("lab-") || id.startsWith("ai-")) {
				const unknown = isSharingUnknown ? SHARING_UNKNOWN : unknownConsent;
				const blocked = notOwned ?? shared ?? unknown;
				if (blocked) return blocked;
				return effectiveAiEnabled
					? null
					: { reason: "Assist is off.", fix: { id: "toggle-ai" } };
			}
			if (id === "cycle-dim-scope") {
				return settings.focusDim
					? null
					: { reason: "Dimming is off.", fix: { id: "toggle-focus-dim" } };
			}
			if (id.startsWith("toggle-lint-")) {
				return settings.lint
					? null
					: { reason: "Style check is off.", fix: { id: "toggle-lint" } };
			}
			if (id.startsWith("theme-")) {
				return darkPalettes
					? null
					: { reason: "This colour theme is for dark mode only." };
			}
			if (OWNER_ACTIONS.has(id)) return notOwned;
			if (id.startsWith("piece-lang-")) {
				if (noDocument) return noDocument;
				return activeMode === "preview"
					? {
							reason:
								"Switch to rich text, Markdown or Vim to change the piece language.",
						}
					: null;
			}
			if (DOCUMENT_ACTIONS.has(id) || id.startsWith("format-")) {
				return noDocument;
			}
			return null;
		},
		[
			activeDocId,
			activeDocIsOwned,
			activeDocShared,
			activeMode,
			isSharingUnknown,
			isConsentUnknown,
			areBranchesUnread,
			isMac,
			isMobile,
			paneCount,
			canReview,
			canComment,
			hasShareEnded,
			effectiveAiEnabled,
			settings.focusDim,
			settings.lint,
			darkPalettes,
		],
	);
	const actionState = useMemo(
		(): ActionState => ({
			"toggle-outline": sideTool === "outline",
			"toggle-notes": sideTool === "notes",
			"toggle-overflow": sideTool === "overflow",
			"writing-check": sideTool === "check",
			"toggle-comments": sideTool === "comments",
			"toggle-assist": sideTool === "assist",
			"toggle-ai": settings.aiEnabled && hasCurrentAiConsent,
			"toggle-sheet": settings.showsSheet,
			"toggle-compact-status": settings.compactStatusBar,
			"toggle-notes-pin": settings.notesPinned,
			"toggle-status": statusVisible,
			"toggle-focus": zen,
			"toggle-font": settings.readingFont === "serif",
			"toggle-spellcheck": settings.spellcheck,
			"toggle-lint": settings.lint,
			"toggle-lint-passive": settings.lintCategories.passive,
			"toggle-lint-readability": settings.lintCategories.readability,
			"toggle-lint-adverb": settings.lintCategories.adverb,
			"toggle-lint-weasel": settings.lintCategories.weasel,
			"toggle-smart-paste": settings.smartPaste,
			"toggle-toolbar": settings.formattingToolbar,
			"toggle-typewriter": settings.typewriter,
			"toggle-focus-dim": settings.focusDim,
			"toggle-focus-blur": settings.focusBlur,
			"toggle-quiet-chrome": settings.quietChrome,
			"cycle-dim-scope": settings.focusDimScope === "paragraph",
			"toggle-email-preview": emailPreviewOn,
		}),
		[
			sideTool,
			settings,
			hasCurrentAiConsent,
			statusVisible,
			zen,
			emailPreviewOn,
		],
	);

	const runAction = useCallback((id: ActionId) => actionMap[id](), [actionMap]);

	const dispatchRef = useRef(runAction);
	dispatchRef.current = runAction;

	useEffect(() => {
		if (!workspace) return;

		// The keyboard handler routes every action with an `ActionId` equivalent into
		// the SAME action map (via the stable dispatchRef), so there is one
		// implementation per action. The handful of cases below have no `ActionId`
		// (palette / switcher open, spatial focus) or are parameterized by the chord
		// (mode switch/cycle, split direction — the chord split is mobile-gated via
		// `isMobileRef` to match the palette's `split-v`/`split-h`), so the handler
		// performs those directly. Routing through dispatchRef also keeps this effect's
		// deps minimal so the listener isn't re-subscribed on state changes.
		const handler = createAppShortcutHandler(
			(action) => {
				switch (action.type) {
					case "open-palette":
						openPalette();
						return;
					case "open-document-switcher":
						setDocumentSwitcherOpen(true);
						return;
					case "new-document":
						dispatchRef.current("new-document");
						return;
					case "switch-mode":
						dispatchModeSwitch(action.mode);
						return;
					case "cycle-mode": {
						const leaf = findLeaf(workspace.paneTree, workspace.activePaneId);
						const current = leaf?.mode ?? "rich";
						dispatchModeSwitch(resolveModeAction(current, action.direction));
						return;
					}
					case "split-pane":
						// Mobile renders only the active pane, so a split would silently
						// mutate an invisible tree — gate it exactly like the palette's
						// `split-v`/`split-h` (lib/studio/action-map.ts).
						if (isMobileRef.current) return;
						actions.splitActivePane(action.direction);
						return;
					case "close-pane":
						dispatchRef.current("close-pane");
						return;
					case "focus-pane":
						dispatchRef.current(
							action.direction === "next" ? "focus-next" : "focus-prev",
						);
						return;
					case "focus-spatial":
						actions.focusDirection(action.direction);
						return;
					case "undo":
						dispatchRef.current("undo");
						return;
					case "redo":
						dispatchRef.current("redo");
						return;
					case "checkpoint":
						dispatchRef.current("checkpoint");
						return;
					case "open-undo-tree":
						dispatchRef.current("undo-tree");
						return;
					case "open-version-history":
						dispatchRef.current("version-history");
						return;
					case "copy-rich":
						dispatchRef.current("copy-rich");
						return;
					case "copy-markdown":
						dispatchRef.current("copy-markdown");
						return;
					case "export":
						openPalette("all", "export");
						return;
					case "toggle-status":
						dispatchRef.current("toggle-status");
						return;
					case "toggle-focus":
						dispatchRef.current("toggle-focus");
						return;
					case "toggle-typewriter":
						dispatchRef.current("toggle-typewriter");
						return;
					case "toggle-focus-dim":
						dispatchRef.current("toggle-focus-dim");
						return;
					case "toggle-focus-blur":
						dispatchRef.current("toggle-focus-blur");
						return;
					case "toggle-spellcheck":
						dispatchRef.current("toggle-spellcheck");
						return;
					case "writing-check":
						dispatchRef.current("writing-check");
						return;
					case "next-issue":
						dispatchRef.current("next-issue");
						return;
					case "add-flag":
						dispatchRef.current("add-flag");
						return;
					case "toggle-notes":
						dispatchRef.current("toggle-notes");
						return;
					case "stash-in-overflow":
						dispatchRef.current("stash-in-overflow");
						return;
					case "ghost":
						dispatchRef.current("ghost");
						return;
					case "alternatives":
						dispatchRef.current("alternatives");
						return;
					case "ai-alternatives":
						dispatchRef.current("ai-alternatives");
						return;
					case "open-go-to-heading":
						dispatchRef.current("go-to-heading");
						return;
					case "toggle-outline":
						dispatchRef.current("toggle-outline");
						return;
					case "find-replace":
						dispatchRef.current("find-replace");
						return;
					case "format-bold":
						dispatchRef.current("format-bold");
						return;
					case "format-italic":
						dispatchRef.current("format-italic");
						return;
					case "ai-transform":
						dispatchRef.current("ai-transform");
						return;
					case "ai-critique":
						dispatchRef.current("ai-critique");
						return;
					case "ai-related":
						dispatchRef.current("ai-related");
						return;
				}
			},
			() => activeModeRef.current,
		);

		// Attach at window level (capture) so reserved chords like Cmd/Ctrl+P are
		// intercepted before the browser's default (print) regardless of focus.
		window.addEventListener("keydown", handler, true);
		return () => window.removeEventListener("keydown", handler, true);
	}, [actions, openPalette, setDocumentSwitcherOpen, workspace]);

	if (loading || !workspace) {
		return <OpeningPage />;
	}

	const showEmpty =
		documents?.length === 0 &&
		sharedWithMe?.length === 0 &&
		activeDocId === null;
	const chooseTool = (tool: SideTool) => {
		if (sideTool === "assist" && tool !== "assist") leaveAssist();
		setDraftToCompare(null);
		setSideTool(tool);
	};
	const suggestions =
		checksOn && activeCheck && activeMode !== "preview"
			? { count: suggestionCount(activeCheck) }
			: null;
	const goFromPanel = (go: () => void) => {
		if (isMobile) flushSync(() => setSideTool(null));
		go();
	};
	const assistAvailability =
		isSharingUnknown ||
		(activeDocIsOwned && !activeDocShared && isConsentUnknown)
			? "unknown"
			: !activeDocIsOwned
				? "not-owned"
				: activeDocShared
					? "shared"
					: effectiveAiEnabled
						? "ready"
						: "off";
	const retryAssist =
		retrySharing ?? (isConsentUnknown && consentError ? retryConsent : null);
	const assistResult = !panels ? null : lab?.review && !lab.review.walk ? (
		resultsUi ? (
			<resultsUi.FindingsPanel
				review={lab.review}
				lab={{
					...lab,
					showFinding: (index) => goFromPanel(() => lab.showFinding(index)),
				}}
			/>
		) : null
	) : assistView === "review" && aiReview && aiReview.state !== "idle" ? (
		<panels.AiReviewPanel
			review={aiReview}
			onRetry={reviewDraft}
			onOpenReview={() => {
				leaveAssist();
				setSideTool("comments");
				if (hasOpenBranches) setReviewOpen(true);
			}}
		/>
	) : assistView === "related" ? (
		<panels.RelatedPassagesPanel
			activeDocumentId={activeDocId}
			getSourceMarkdown={getSavedMarkdown}
			getQueryText={getActiveCaretSection}
			getSourceNodeId={() => activeHistoryRef.current?.currentNodeId ?? null}
			onOpenPassage={(documentId, charStart) =>
				goFromPanel(() => openRelatedPassage(documentId, charStart))
			}
			onRefresh={handleReindex}
		/>
	) : null;
	const closeWordings = () => {
		toolsApiRef.current?.alternatives.restore();
		toolsApiRef.current?.alternatives.close();
		dispatchFocusEditor();
	};
	const viewMenu = {
		settings,
		darkPalettes,
		statusVisible,
		zen,
		canSplit: !isMobile,
		onRun: runAction,
	};
	const chromeHidden = zen && !chromeRevealed;
	const hasSaveFailed = Boolean(activeSync?.blockedWrite);
	// Quiet chrome fades slowly out and quickly back, like the Mac app. The status
	// bar keeps a trace: the word count and saved state are safety nets.
	const quietFade = quiet
		? "duration-[450ms] ease-in-out"
		: "duration-[200ms] ease-in-out";

	const topChromeClass = cn(
		"z-30 flex flex-col transition-[transform,opacity] duration-[var(--motion-base)] ease-[var(--ease-out)] motion-reduce:transition-none",
		zen ? "fixed inset-x-0 top-0" : "shrink-0",
		chromeHidden && "pointer-events-none -translate-y-full opacity-0",
		!zen && quietFade,
		quiet && "opacity-0",
	);
	const bottomChromeClass = cn(
		"z-30 transition-[transform,opacity] duration-[var(--motion-base)] ease-[var(--ease-out)] motion-reduce:transition-none",
		zen ? "fixed inset-x-0 bottom-0" : "shrink-0",
		chromeHidden &&
			!hasSaveFailed &&
			"pointer-events-none translate-y-full opacity-0",
		!zen && quietFade,
		quiet && !hasSaveFailed && "opacity-30",
	);

	return (
		<StudioSettingsProvider value={settings}>
			<div
				className="relative flex h-dvh flex-col bg-[var(--color-bg-app)]"
				style={
					{
						"--reading-scale": settings.readingScale,
						"--reading-font":
							settings.readingFont === "serif"
								? "var(--font-app-serif)"
								: "var(--font-app-sans)",
					} as React.CSSProperties
				}
				spellCheck={settings.spellcheck}
			>
				<div className={topChromeClass} {...chromeHoverProps}>
					<header className="flex h-10 shrink-0 items-center justify-between gap-[var(--space-2)] border-b border-[var(--color-line)] bg-[var(--color-bg-app)] px-[var(--space-2)]">
						<h1 className="sr-only">
							{activeDocId ? `${activeTitle} in Recto` : "Recto"}
						</h1>
						<div className="flex min-w-0 flex-1 items-center gap-[var(--space-1)]">
							{showEmpty ? (
								<span
									aria-hidden
									className="select-none px-2 font-[family-name:var(--font-app-serif)] text-[length:var(--text-ui)] font-semibold tracking-tight text-[var(--color-ink-secondary)]"
								>
									Recto
								</span>
							) : (
								<Button
									variant="ghost"
									size="sm"
									title={withShortcut("Open another document", "open-document")}
									aria-label={
										activeDocId ? `${activeTitle}. Documents` : "Documents"
									}
									aria-haspopup="dialog"
									className="min-w-0 max-w-full shrink justify-start text-[var(--color-ink-secondary)]"
									onClick={() => setDocumentSwitcherOpen(true)}
								>
									<span className="min-w-0 truncate">
										{activeDocId ? activeTitle : "Documents"}
									</span>
									<ChevronsUpDown
										aria-hidden
										className="text-[var(--color-ink-tertiary)]"
									/>
								</Button>
							)}
							{canReview && (
								<Button
									variant="ghost"
									size="sm"
									className="bg-[var(--color-accent-wash)] font-normal text-[var(--color-accent-2)]"
									aria-label={`Review ${openBranchCount} ${openBranchCount === 1 ? "suggestion" : "suggestions"}`}
									title="Review suggestions"
									onClick={() => setReviewOpen(true)}
								>
									<GitBranch aria-hidden />
									{openBranchCount}
									<span className="max-sm:hidden">
										{openBranchCount === 1 ? "suggestion" : "suggestions"}
									</span>
								</Button>
							)}
						</div>
						<div className="flex shrink-0 items-center gap-0.5">
							<Button
								variant="ghost"
								size="icon-sm"
								title={
									isMac ? "Command palette (⌘K)" : "Command palette (Ctrl+K)"
								}
								aria-label="Command palette"
								className="text-[var(--color-ink-tertiary)]"
								onClick={() => openPalette()}
							>
								<CommandIcon aria-hidden />
							</Button>
							{activeDocId && (
								<>
									<ShareMenu canShare={activeDocIsOwned} onRun={runAction} />
									<ViewMenu {...viewMenu} />
								</>
							)}
							<AccountMenu
								isMac={isMac}
								onOpenInMacApp={
									canOpenInMacApp
										? () => runAction("open-in-mac-app")
										: undefined
								}
								onSignOut={() => void handleSignOut()}
								onDeleteAccount={() => setDeleteAccountOpen(true)}
							/>
							{activeDocId && (
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={sideTool ? "Hide side panel" : "Show side panel"}
									title={sideTool ? "Hide side panel" : "Show side panel"}
									aria-pressed={sideTool !== null}
									className="text-[var(--color-ink-tertiary)] aria-pressed:text-[var(--color-ink-primary)]"
									onClick={() => toggleTool(sideTool ?? lastToolRef.current)}
								>
									<PanelRight aria-hidden />
								</Button>
							)}
						</div>
					</header>

					{!showEmpty && settings.formattingToolbar && activeDocId && (
						<TopFormatToolbar
							disabled={activeMode === "preview"}
							onUndo={() => {
								dispatchRef.current("undo");
								dispatchFocusEditor();
							}}
							onRedo={() => {
								dispatchRef.current("redo");
								dispatchFocusEditor();
							}}
						/>
					)}
				</div>

				<div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
					<main
						data-sheet={settings.showsSheet || undefined}
						inert={isMobile && sideTool !== null && !wordingsOpen}
						className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-bg-app)]"
					>
						{showEmpty ? (
							<EmptyState onCreate={handleCreate} pending={creating} />
						) : (
							<div
								className="min-h-0 flex-1"
								inert={
									documentActions.draft !== null &&
									documentActions.draft?.target !== activeDocId
								}
							>
								{/* Mobile: side-by-side splits don't fit, so render only the active
							    pane full-screen. The split tree still persists and returns on a
							    wider viewport; panes are reachable via "Focus next/prev pane". */}
								<RenderPaneNode
									node={
										isMobile && activeLeaf ? activeLeaf : workspace.paneTree
									}
									onOpenSwitcher={() => setDocumentSwitcherOpen(true)}
									onCreate={() => void handleCreate()}
									onCompareDraft={compareDraft}
								/>
							</div>
						)}
						{documentActions.draft && (
							<OpeningDocument
								draft={documentActions.draft}
								finish={documentActions.finishDraft}
								activeId={activeDocId}
								paneId={activePaneId}
								registry={registry}
							/>
						)}
					</main>
					{panels ? (
						<panels.SidePanel
							tool={sideTool}
							tools={tools}
							task={
								alternatives?.targets && activeDocIsOwned
									? {
											title: "Wordings",
											body: (
												<panels.AlternativesPanel
													key={JSON.stringify(alternatives.targets)}
													alternatives={alternatives}
													suggest={
														effectiveAiEnabled ? lab?.suggest : undefined
													}
													suggesting={lab?.busy?.kind === "suggest"}
												/>
											),
											onClose: closeWordings,
										}
									: null
							}
							onToolChange={chooseTool}
							onClose={closeSidePanel}
							bodies={{
								outline: (
									<panels.OutlinePanel
										headings={outline}
										flaggedHeadings={flaggedHeadings}
										onJumpToHeading={(index) =>
											goFromPanel(() => {
												jumpToHeading(index);
												dispatchFocusEditor();
											})
										}
									/>
								),
								notes: (
									<panels.NotesPanel
										canPin={!isMobile}
										pinned={settings.notesPinned}
										onTogglePin={toggleNotesPinned}
										flags={flagState.flags}
										onGoTo={(index) =>
											goFromPanel(() => flagState.goToFlag(index))
										}
										onResolve={flagState.resolveFlag}
									/>
								),
								overflow: (
									<panels.OverflowPanel
										notes={overflowNotes}
										onMoveIntoDraft={(from, text) =>
											withTools(
												(api) =>
													void api.overflowMoves.moveIntoDraft(from, text),
											)
										}
									/>
								),
								comments: activeDocId && (
									<panels.CommentsPanel
										key={activeDocId}
										documentId={activeDocId}
										isOwner={activeDocIsOwned}
										draft={commentDraft}
										focusedCommentId={focusedCommentId}
										onClearFocusedComment={() => setFocusedCommentId(null)}
										onClearDraft={() => setCommentDraft(null)}
										onJumpToComment={(anchor) =>
											goFromPanel(() => jumpToComment(anchor))
										}
									/>
								),
								history: activeDocId && (
									<panels.HistoryPanel
										key={`${activeDocId}:${compareNodeId ?? ""}`}
										documentId={activeDocId}
										compareWith={compareNodeId}
										view={historyView}
										onViewChange={setHistoryView}
									/>
								),
								check: !activeDocId ? null : !checkUi ? (
									<EditorLoading load={writingCheckUi.load} />
								) : (
									<checkUi.CheckPanel
										key={activeDocId}
										isPreview={activeMode === "preview"}
										isOpening={activeSync?.markdown === null}
										pieceLanguage={activePieceLanguage}
										onPieceLanguageChange={
											activeDocIsOwned ||
											(sharedWithMe?.find((d) => d._id === activeDocId)
												?.role === "suggester" &&
												!hasShareEnded)
												? dispatchSetDocumentLanguage
												: undefined
										}
										onGoTo={goFromPanel}
										canRewrite={activeDocIsOwned}
										onProofread={
											canUseLab ? () => runAction("lab-proofread") : undefined
										}
									/>
								),
								assist: (
									<panels.AssistPanel
										availability={assistAvailability}
										onCheckAgain={retryAssist}
										busy={(lab?.busy ?? null) !== null}
										reviewFirst={settings.aiTransformMode === "pending"}
										result={assistResult}
										savedKeyLast4={savedKeyLast4}
										onBack={leaveAssist}
										onReviewFirstChange={settings.toggleAiTransformMode}
										onRun={(id) =>
											showsInDraft(id)
												? goFromPanel(() => runAction(id))
												: runAction(id)
										}
										onManageKey={() => setAssistKeyOpen(true)}
										onManageShare={
											activeDocIsOwned
												? () => setShareDialogOpen(true)
												: undefined
										}
									/>
								),
							}}
						/>
					) : (
						(sideTool || wordingsOpen) && (
							<SidePanelOpening
								isTask={wordingsOpen}
								takesFocus={wordingsOpen || commentDraft !== null}
								onClose={wordingsOpen ? closeWordings : closeSidePanel}
							/>
						)
					)}
				</div>

				{!showEmpty && canUseLab && resultsUi && lab && (
					<resultsUi.LabBar lab={lab} />
				)}
				{!showEmpty &&
					canUseLab &&
					resultsUi &&
					lab &&
					lab.busy === null &&
					lab.proposal === null &&
					lab.review?.walk && (
						<resultsUi.MetaphorMargin
							lab={lab}
							review={lab.review}
							activePaneId={activePaneId ?? null}
							activeDocId={activeDocId ?? null}
							activeMode={activeMode}
						/>
					)}

				{!showEmpty && (statusVisible || hasSaveFailed) && activeSync && (
					<div className={bottomChromeClass} {...chromeHoverProps}>
						<SyncStatusBar
							display={<StatusDisplay {...viewMenu} />}
							sync={activeSync}
							mode={activeMode}
							onModeChange={dispatchModeSwitch}
							suggestions={suggestions}
							onOpenWritingCheck={() => toggleTool("check")}
							wordCount={activeSync.wordCount}
							readingMinutes={readingTimeMinutes(activeSync.wordCount)}
							sessionWords={sessionWords}
							todayWords={todayWords}
							streakDays={streakDays}
							goalProgress={goalProgressValue}
							goalTarget={goalTarget}
							goalLabel={goalLabel}
							goalOpen={goalConfigOpen}
							onGoalOpenChange={setGoalConfigOpen}
							goalSettings={settings}
						/>
					</div>
				)}

				<LazyDialog
					module={studioDialogs}
					open={commandOpen}
					onClose={() => setCommandOpen(false)}
				>
					{({ CommandPalette }) => (
						<CommandPalette
							open={commandOpen}
							onOpenChange={setCommandOpen}
							scope={commandScope}
							initialQuery={commandQuery}
							documents={allDocuments}
							headings={outline}
							state={actionState}
							whyUnavailable={whyUnavailable}
							onRunAction={runAction}
							onOpenDocument={(id) => {
								actions.setPaneDocument(workspace.activePaneId, id);
								dispatchFocusEditor();
							}}
							onJumpToHeading={(index) => {
								jumpToHeading(index);
								dispatchFocusEditor();
							}}
						/>
					)}
				</LazyDialog>

				<LazyDialog
					module={studioDialogs}
					open={documentSwitcherOpen}
					onClose={() => setDocumentSwitcherOpen(false)}
				>
					{({ DocumentSwitcher }) => (
						<DocumentSwitcher
							open={documentSwitcherOpen}
							onOpenChange={setDocumentSwitcherOpen}
							canSplit={!isMobile}
							documentActions={documentActions}
						/>
					)}
				</LazyDialog>

				{!showEmpty && activeDocId && checkUi && (
					<checkUi.IssueCard
						rewriting={
							lab
								? {
										availability: assistAvailability,
										turnOn: toggleAiEnabled,
										ask: lab.rewriteIssue,
										recall: lab.recallRewrites,
										isCurrent: lab.isCurrentRewrite,
										apply: lab.applyRewrite,
									}
								: undefined
						}
					/>
				)}

				<LazyDialog
					module={studioDialogs}
					open={shortcutsOpen}
					onClose={() => setShortcutsOpen(false)}
				>
					{({ ShortcutsDialog }) => (
						<ShortcutsDialog
							open={shortcutsOpen}
							onOpenChange={setShortcutsOpen}
						/>
					)}
				</LazyDialog>

				<FlagNote flags={flagState} />

				{activeDocId && activeDocIsOwned && (
					<LazyDialog
						module={studioDialogs}
						open={shareDialogOpen}
						onClose={() => setShareDialogOpen(false)}
					>
						{({ ShareDialog }) => (
							<ShareDialog
								documentId={activeDocId}
								title={activeTitle}
								open={shareDialogOpen}
								onOpenChange={(open) => {
									setShareDialogOpen(open);
									if (!open) dispatchFocusEditor();
								}}
							/>
						)}
					</LazyDialog>
				)}

				<LazyDialog
					module={studioDialogs}
					open={deleteAccountOpen}
					onClose={() => setDeleteAccountOpen(false)}
				>
					{({ DeleteAccountDialog }) => (
						<DeleteAccountDialog
							open={deleteAccountOpen}
							onOpenChange={(open) => {
								setDeleteAccountOpen(open);
								if (!open) dispatchFocusEditor();
							}}
							onDeleted={() => void handleAccountDeleted()}
						/>
					)}
				</LazyDialog>

				{activeDocId && activeDocIsOwned && (
					<LazyDialog
						module={studioPanels}
						open={reviewOpen}
						onClose={() => setReviewOpen(false)}
					>
						{({ ReviewSurface }) => (
							<ReviewSurface
								documentId={activeDocId}
								open={reviewOpen}
								onClose={() => {
									setReviewOpen(false);
									dispatchFocusEditor();
								}}
								onShare={() => {
									setReviewOpen(false);
									setShareDialogOpen(true);
								}}
							/>
						)}
					</LazyDialog>
				)}

				{effectiveAiEnabled && aiTransform && (
					<LazyDialog
						module={studioDialogs}
						open={aiPopover.open}
						onClose={() => setAiPopover((p) => ({ ...p, open: false }))}
					>
						{({ AiTransformPopover }) => (
							<AiTransformPopover
								open={aiPopover.open}
								onOpenChange={(open) => {
									setAiPopover((p) => ({ ...p, open }));
									if (!open) {
										aiTransform.reset();
										dispatchFocusEditor();
									}
								}}
								selection={aiPopover.selection}
								state={aiTransform.state}
								onRun={runAiTransform}
								onAccept={aiTransform.accept}
								onReject={aiTransform.reject}
								onCancel={aiTransform.cancel}
								onReconcile={() => void aiTransform.reconcile()}
							/>
						)}
					</LazyDialog>
				)}

				{toolsModule && (
					<toolsModule.StudioToolsBridge
						activeDocId={activeDocId}
						workspace={workspace}
						registry={registry}
						activeMode={activeMode}
						effectiveAiEnabled={effectiveAiEnabled}
						activeDocIsOwned={activeDocIsOwned}
						aiTransformMode={settings.aiTransformMode}
						projectionGeneration={activeSync?.projectionGeneration ?? null}
						getActiveMarkdown={getActiveMarkdown}
						getController={getActiveController}
						setPaneDocument={actions.setPaneDocument}
						overflowNotes={overflowNotes}
						isMobile={isMobile}
						apiRef={toolsApiRef}
						onStateChange={handleToolsStateChange}
					/>
				)}

				<AskHost />
				<Toaster />
				{macNudgeOpen && <MacAppNudge onClose={closeMacNudge} />}
				<LazyDialog
					module={studioDialogs}
					open={aiConsentOpen}
					onClose={() => setAiConsentOpen(false)}
				>
					{({ AiConsentDialog }) => (
						<AiConsentDialog
							open={aiConsentOpen}
							busy={aiConsentBusy}
							error={aiConsentError}
							onOpenChange={(open) => {
								setAiConsentOpen(open);
								if (!open) setAiConsentError(null);
							}}
							onAccept={() => void handleAcceptAiConsent()}
						/>
					)}
				</LazyDialog>
				<LazyDialog
					module={studioDialogs}
					open={assistKeyOpen}
					onClose={() => setAssistKeyOpen(false)}
				>
					{({ AssistKeyDialog }) => (
						<AssistKeyDialog
							open={assistKeyOpen}
							savedLast4={savedKeyLast4 ?? null}
							returnFocus={() =>
								aiPopover.open ? null : document.getElementById(ASSIST_FOCUS_ID)
							}
							onOpenChange={(open) => {
								setAssistKeyOpen(open);
								if (!open && !aiPopover.open && sideTool !== "assist") {
									dispatchFocusEditor();
								}
							}}
						/>
					)}
				</LazyDialog>
			</div>
		</StudioSettingsProvider>
	);
}

export function StudioShell() {
	const router = useRouter();
	const { isAuthenticated, isLoading: authLoading } = useConvexAuth();

	useEffect(() => {
		if (!authLoading && !isAuthenticated) {
			const here = encodeURIComponent(window.location.href);
			router.replace(`/login?redirect_url=${here}`);
		}
	}, [authLoading, isAuthenticated, router]);

	if (authLoading || !isAuthenticated) {
		return <OpeningPage />;
	}

	return (
		<WorkspaceProvider enabled={isAuthenticated}>
			<StudioWorkspace />
		</WorkspaceProvider>
	);
}
