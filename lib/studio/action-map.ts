"use client";

import type { HistoryView } from "@/components/history/history-panel";
import type { Id } from "@/convex/_generated/dataModel";
import { dispatchFormat, type FormatCommand } from "@/lib/editor/format";
import { dispatchSetDocumentLanguage } from "@/lib/events";
import {
	copyAsMarkdown,
	copyAsRichText,
	type ExportSource,
} from "@/lib/export/clipboard";
import { exportDocx, exportFile } from "@/lib/export/load";
import { macAppDocumentURL } from "@/lib/handoff/document-link";
import { MAC_APP_DOWNLOAD_URL } from "@/lib/handoff/mac-app";
import type { HistoryController } from "@/lib/history/use-document-history";
import type { ActionId, FormatActionId } from "@/lib/keyboard/actions";
import {
	dispatchModeSwitch,
	resolveModeAction,
} from "@/lib/keyboard/app-shortcuts";
import type { Mode } from "@/lib/modes/types";
import { SOURCE_REPOSITORY_URL } from "@/lib/project-links";
import { VARIETY_TAGS } from "@/lib/proofing/variety";
import type { SideTool } from "@/lib/studio/settings-schema";
import type { StudioSettingsApi } from "@/lib/studio/use-studio-settings";
import { toast } from "@/lib/ui/toast";
import type { WorkspaceActions } from "@/lib/workspace/use-workspace-persistence";
import type { ReviewPass, TrimTarget } from "@/lib/writing/lab";

export type ActionMapDeps = {
	settings: StudioSettingsApi;
	actions: WorkspaceActions;
	isMobile: boolean;
	/** Live active-pane lens (for the cycle-next/prev actions). */
	getActiveMode: () => Mode;
	/** The active document's history controller (for undo/redo). */
	getController: () => HistoryController | null;
	handleCreate: () => void | Promise<void>;
	handleCheckpoint: () => void;
	handleReindex: () => void | Promise<void>;
	getExportSource: () => ExportSource | null;
	openFindReplace: () => void;
	summonAiTransform: () => void;
	summonAddComment: () => void;
	addFlag: () => void;
	goToNextIssue: () => void;
	showWritingCheck: () => void;
	stashInOverflow: () => void;
	toggleGhost: () => void;
	openAlternatives: () => void;
	/** The Lab's passes (plan 026); each needs effective AI on an owned document. */
	suggestAlternatives: () => void;
	labReview: (pass: ReviewPass) => void;
	labTrim: (target: TrimTarget) => void;
	effectiveAiEnabled: boolean;
	activeDocId: Id<"documents"> | null;
	activeDocIsOwned: boolean;
	canComment: boolean;
	goToHeading: () => void;
	openSwitcher: () => void;
	renameDocument: () => void;
	deleteDocument: () => void;
	showShortcuts: () => void;
	toggleTool: (tool: SideTool) => void;
	showHistory: (view: HistoryView) => void;
	reviewDraft: () => void;
	findRelated: () => void;
	toggleEmailPreview: () => void;
	editEmailFields: () => void;
	setShareDialogOpen: (open: boolean) => void;
	setReviewOpen: (open: boolean) => void;
	setStatusVisible: (updater: (v: boolean) => boolean) => void;
	setZen: (updater: (v: boolean) => boolean) => void;
	setGoalConfigOpen: (open: boolean) => void;
	toggleAiEnabled?: () => void;
	openInMacApp?: (documentId: Id<"documents">) => void;
};

/**
 * The single application action registry (blueprint 13 §7.3.4): one
 * `Record<ActionId, () => void>` that both surfaces call directly — the command
 * palette / menu (via `onRunAction`) and the capture-phase keyboard handler. One
 * implementation per action; the keyboard handler routes its chord actions into
 * this same map (with a handful of parameterized / chord-only behaviors it owns
 * directly: palette/switcher open, spatial focus, the un-gated split, and the
 * parameterized mode switch/cycle).
 */
export function createActionMap(
	deps: ActionMapDeps,
): Record<ActionId, () => void> {
	const {
		settings,
		actions,
		isMobile,
		getActiveMode,
		getController,
		handleCreate,
		handleCheckpoint,
		handleReindex,
		getExportSource,
		openFindReplace,
		summonAiTransform,
		summonAddComment,
		effectiveAiEnabled,
		activeDocId,
		activeDocIsOwned,
		canComment,
		setShareDialogOpen,
		setReviewOpen,
		setStatusVisible,
		setZen,
		setGoalConfigOpen,
	} = deps;

	return {
		"new-document": () => void handleCreate(),
		"open-document": () => deps.openSwitcher(),
		"rename-document": () => {
			if (activeDocId && activeDocIsOwned) deps.renameDocument();
		},
		"delete-document": () => {
			if (activeDocId && activeDocIsOwned) deps.deleteDocument();
		},
		"open-in-mac-app": () => {
			if (!activeDocId) return;
			if (deps.openInMacApp) {
				deps.openInMacApp(activeDocId);
				return;
			}
			window.location.assign(macAppDocumentURL(activeDocId));
		},
		"download-mac-app": () => window.location.assign(MAC_APP_DOWNLOAD_URL),
		"view-source": () =>
			window.open(SOURCE_REPOSITORY_URL, "_blank", "noopener,noreferrer"),
		"mode-rich": () => dispatchModeSwitch("rich"),
		"mode-raw": () => dispatchModeSwitch("raw"),
		"mode-vim": () => dispatchModeSwitch("vim"),
		"mode-preview": () => dispatchModeSwitch("preview"),
		"cycle-next": () =>
			dispatchModeSwitch(resolveModeAction(getActiveMode(), "next")),
		"cycle-prev": () =>
			dispatchModeSwitch(resolveModeAction(getActiveMode(), "prev")),
		"split-v": () => {
			// Splits are hidden on mobile (only the active pane renders), so
			// creating one would silently mutate an invisible tree.
			if (isMobile) return;
			actions.splitActivePane("horizontal");
		},
		"split-h": () => {
			if (isMobile) return;
			actions.splitActivePane("vertical");
		},
		"close-pane": () => actions.closeActivePane(),
		"focus-next": () => actions.focusNextPane(),
		"focus-prev": () => actions.focusPrevPane(),
		"go-to-heading": () => deps.goToHeading(),
		"toggle-outline": () => deps.toggleTool("outline"),
		checkpoint: () => handleCheckpoint(),
		"undo-tree": () => {
			if (activeDocId && activeDocIsOwned) deps.showHistory("tree");
		},
		"version-history": () => {
			if (activeDocId && activeDocIsOwned) deps.showHistory("versions");
		},
		undo: () => getController()?.undo(),
		redo: () => getController()?.redo(),
		"manage-sharing": () => {
			if (activeDocId && activeDocIsOwned) setShareDialogOpen(true);
		},
		"review-surface": () => {
			if (activeDocId && activeDocIsOwned) setReviewOpen(true);
		},
		"toggle-comments": () => {
			if (canComment) deps.toggleTool("comments");
		},
		"add-comment": () => {
			if (canComment) summonAddComment();
		},
		"add-flag": () => deps.addFlag(),
		"toggle-notes": () => deps.toggleTool("notes"),
		"toggle-overflow": () => {
			if (deps.activeDocIsOwned) deps.toggleTool("overflow");
		},
		"stash-in-overflow": () => {
			if (deps.activeDocIsOwned) deps.stashInOverflow();
		},
		ghost: () => {
			if (deps.activeDocIsOwned) deps.toggleGhost();
		},
		alternatives: () => {
			if (deps.activeDocIsOwned) deps.openAlternatives();
		},
		...labActions(deps),
		"toggle-ai": () => (deps.toggleAiEnabled ?? settings.toggleAiEnabled)(),
		"toggle-assist": () => deps.toggleTool("assist"),
		"toggle-transform-mode": () => settings.toggleAiTransformMode(),
		"ai-transform": () => {
			if (effectiveAiEnabled) summonAiTransform();
		},
		"ai-critique": () => {
			// `effectiveAiEnabled` already folds in the 010 no-AI-on-shared gate
			// (settings.aiEnabled && !activeDocShared), so AI review only runs on
			// the owner's own un-shared doc — never on a shared/shared-with-me doc.
			if (effectiveAiEnabled) deps.reviewDraft();
		},
		"ai-related": () => {
			if (effectiveAiEnabled) deps.findRelated();
		},
		"ai-reindex": () => {
			if (effectiveAiEnabled) void handleReindex();
		},
		"copy-rich": () => {
			const source = getExportSource();
			if (source) void copyAsRichText(source);
		},
		"copy-markdown": () => {
			const source = getExportSource();
			if (source)
				void copyAsMarkdown({
					...source,
					markdown: source.sourceMarkdown ?? source.markdown,
				});
		},
		"export-md": () => {
			const source = getExportSource();
			if (source)
				void exportFile
					.load()
					.then((m) => m.exportMarkdownFile(source))
					.catch(() =>
						toast(
							"Export did not load. Check your connection, then try again.",
							"error",
						),
					);
		},
		"export-html": () => {
			const source = getExportSource();
			if (source)
				void exportFile
					.load()
					.then((m) => m.exportHtmlFile(source))
					.catch(() =>
						toast(
							"Export did not load. Check your connection, then try again.",
							"error",
						),
					);
		},
		"export-docx": () => {
			const source = getExportSource();
			if (source)
				void exportDocx
					.load()
					.then((m) => m.exportDocxFile(source))
					.catch(() =>
						toast(
							"Export did not load. Check your connection, then try again.",
							"error",
						),
					);
		},
		"find-replace": () => openFindReplace(),
		"toggle-sheet": () => settings.toggleSheet(),
		"toggle-compact-status": () => settings.toggleCompactStatusBar(),
		"toggle-notes-pin": () => settings.toggleNotesPinned(),
		"toggle-status": () => setStatusVisible((v) => !v),
		"toggle-focus": () => setZen((v) => !v),
		"toggle-font": () => settings.toggleReadingFont(),
		"zoom-in": () => settings.zoomIn(),
		"zoom-out": () => settings.zoomOut(),
		"zoom-reset": () => settings.zoomReset(),
		"toggle-spellcheck": () => {
			if (!settings.spellcheck) deps.showWritingCheck();
			settings.toggleSpellcheck();
		},
		"toggle-lint": () => {
			if (!settings.lint) deps.showWritingCheck();
			settings.toggleLint();
		},
		"writing-check": () => deps.toggleTool("check"),
		"next-issue": () => deps.goToNextIssue(),
		"piece-lang-default": () => dispatchSetDocumentLanguage(""),
		"piece-lang-british": () =>
			dispatchSetDocumentLanguage(VARIETY_TAGS.british),
		"piece-lang-american": () =>
			dispatchSetDocumentLanguage(VARIETY_TAGS.american),
		"piece-lang-australian": () =>
			dispatchSetDocumentLanguage(VARIETY_TAGS.australian),
		"piece-lang-canadian": () =>
			dispatchSetDocumentLanguage(VARIETY_TAGS.canadian),
		"piece-lang-indian": () => dispatchSetDocumentLanguage(VARIETY_TAGS.indian),
		"default-lang-auto": () => settings.setEnglishVariety("auto"),
		"default-lang-british": () => settings.setEnglishVariety("british"),
		"default-lang-american": () => settings.setEnglishVariety("american"),
		"default-lang-australian": () => settings.setEnglishVariety("australian"),
		"default-lang-canadian": () => settings.setEnglishVariety("canadian"),
		"default-lang-indian": () => settings.setEnglishVariety("indian"),
		"toggle-lint-passive": () => settings.toggleLintCategory("passive"),
		"toggle-lint-readability": () => settings.toggleLintCategory("readability"),
		"toggle-lint-adverb": () => settings.toggleLintCategory("adverb"),
		"toggle-lint-weasel": () => settings.toggleLintCategory("weasel"),
		"toggle-smart-paste": () => settings.toggleSmartPaste(),
		"toggle-toolbar": () => settings.toggleFormattingToolbar(),
		"toggle-typewriter": () => settings.toggleTypewriter(),
		"toggle-focus-dim": () => settings.toggleFocusDim(),
		"toggle-focus-blur": () => settings.toggleFocusBlur(),
		"toggle-quiet-chrome": () => settings.toggleQuietChrome(),
		...formatActions(),
		"cycle-dim-scope": () => settings.cycleFocusDimScope(),
		"toggle-email-preview": () => deps.toggleEmailPreview(),
		"edit-email-fields": () => deps.editEmailFields(),
		"show-shortcuts": () => deps.showShortcuts(),
		"set-goal": () => setGoalConfigOpen(true),
		"toggle-goal-style": () => settings.toggleGoalStyle(),
		"toggle-goal-scope": () => settings.toggleGoalScope(),
		"appearance-system": () => settings.setAppearance("system"),
		"appearance-light": () => settings.setAppearance("light"),
		"appearance-dark": () => settings.setAppearance("dark"),
		"theme-twilight": () => settings.setTheme("twilight"),
		"theme-aurora": () => settings.setTheme("aurora"),
		"theme-dawn": () => settings.setTheme("dawn"),
		"theme-moonlit": () => settings.setTheme("moonlit"),
	};
}

/**
 * The Lab's palette entries. AI on the writer's own document only:
 * `effectiveAiEnabled` folds in consent and the no-AI-on-shared gate, and a
 * grantee never runs the owner's AI.
 */
function labActions(
	deps: ActionMapDeps,
): Record<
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
	| "lab-trim-50",
	() => void
> {
	const gated = (run: () => void) => () => {
		if (deps.effectiveAiEnabled && deps.activeDocIsOwned) run();
	};
	return {
		"ai-alternatives": gated(() => deps.suggestAlternatives()),
		"lab-opening": gated(() => deps.labReview("opening")),
		"lab-clarity": gated(() => deps.labReview("clarity")),
		"lab-voice": gated(() => deps.labReview("voice")),
		"lab-proofread": gated(() => deps.labReview("proofread")),
		"lab-tone": gated(() => deps.labReview("tone")),
		"lab-metaphors": gated(() => deps.labReview("metaphors")),
		"lab-trim-10": gated(() => deps.labTrim(10)),
		"lab-trim-20": gated(() => deps.labTrim(20)),
		"lab-trim-30": gated(() => deps.labTrim(30)),
		"lab-trim-50": gated(() => deps.labTrim(50)),
	};
}

/** The palette's Format entries: each runs the toolbar's command on the active pane. */
function formatActions(): Record<FormatActionId, () => void> {
	const format = (command: FormatCommand) => () => dispatchFormat(command);
	return {
		"format-bold": format("bold"),
		"format-italic": format("italic"),
		"format-strike": format("strike"),
		"format-code": format("code"),
		"format-link": format("link"),
		"format-paragraph": format("paragraph"),
		"format-h1": format("h1"),
		"format-h2": format("h2"),
		"format-h3": format("h3"),
		"format-quote": format("quote"),
		"format-bulletList": format("bulletList"),
		"format-orderedList": format("orderedList"),
		"format-codeBlock": format("codeBlock"),
	};
}
