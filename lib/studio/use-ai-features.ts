"use client";

import {
	useCallback,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
} from "react";

import type { AiTransformRequest } from "@/components/ai/ai-transform-popover";
import type { AssistView } from "@/components/ai/assist-panel";
import type { Id } from "@/convex/_generated/dataModel";
import { explainAiError } from "@/lib/ai/explain-error";
import { EDIT_FIRST } from "@/lib/ai/held-text";
import { AI_TRANSFORM_SUMMON_EVENT, assistFlag } from "@/lib/ai/summon";
import { useAiReview } from "@/lib/ai/use-ai-review";
import type { AiTransformSnapshot } from "@/lib/ai/use-ai-transform";
import { useAiTransform } from "@/lib/ai/use-ai-transform";
import { useRag } from "@/lib/ai/use-rag";
import { SELECTION_NOT_FOUND } from "@/lib/editor/handle";
import type { HistoryController } from "@/lib/history/use-document-history";
import { isShownFormOf } from "@/lib/markdown/normalize";
import { passageIn } from "@/lib/markdown/splice";
import type { Mode } from "@/lib/modes/types";
import type { AiTransformMode } from "@/lib/studio/use-studio-settings";
import { toast } from "@/lib/ui/toast";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";

const SAVE_WAIT_MS = 5_000;

type AiPopoverState = {
	open: boolean;
	selection: AiTransformSnapshot | null;
};

type UseAiFeaturesArgs = {
	activeDocId: Id<"documents"> | null;
	workspace: WorkspaceState | null;
	registry: DocumentModelRegistry;
	activeMode: Mode;
	/** settings.aiEnabled && !activeDocShared — the EFFECTIVE AI gate (plans 009/010). */
	effectiveAiEnabled: boolean;
	aiTransformMode: AiTransformMode;
	/** Live canonical markdown of the active doc (handle, falling back to sync). */
	getActiveMarkdown: () => string;
	/** The active document's history controller (for transform commits + reindex). */
	getController: () => HistoryController | null;
	/** Point the active pane at a document (for opening a cited related passage). */
	setPaneDocument: (paneId: string, documentId: Id<"documents"> | null) => void;
};

export type UseAiFeaturesResult = {
	aiTransform: ReturnType<typeof useAiTransform>;
	aiPopover: AiPopoverState;
	setAiPopover: React.Dispatch<React.SetStateAction<AiPopoverState>>;
	aiReview: ReturnType<typeof useAiReview>;
	assistView: AssistView;
	setAssistView: React.Dispatch<React.SetStateAction<AssistView>>;
	summonAiTransform: () => void;
	runAiTransform: (req: AiTransformRequest) => void;
	getSavedMarkdown: () => string;
	handleReindex: () => Promise<void>;
	openRelatedPassage: (documentId: Id<"documents">, charStart: number) => void;
};

export function useAiReviewGate(
	effectiveAiEnabled: boolean,
	resetReview: () => void,
	closeReview: () => void,
): void {
	const previousAiEnabledRef = useRef(true);
	const disableAiReview = useEffectEvent(() => {
		resetReview();
		closeReview();
	});

	useEffect(() => {
		if (previousAiEnabledRef.current === effectiveAiEnabled) return;
		previousAiEnabledRef.current = effectiveAiEnabled;
		if (!effectiveAiEnabled) disableAiReview();
	}, [effectiveAiEnabled]);
}

/**
 * AI features (plan 009 transform + RAG, plan 011 reviewer). Gated behind the
 * EFFECTIVE AI flag (settings.aiEnabled AND the active doc not being shared for
 * review). Owns the transform popover + review/related panel open state, the AI
 * transform summon/run wiring (incl. the out-of-tree selection toolbar event), the
 * on-demand re-index, opening a cited related passage, and keeping the selection
 * toolbar's AI button in sync with the EFFECTIVE flag.
 */
export function useAiFeatures({
	activeDocId,
	workspace,
	registry,
	activeMode,
	effectiveAiEnabled,
	aiTransformMode,
	getActiveMarkdown,
	getController,
	setPaneDocument,
}: UseAiFeaturesArgs): UseAiFeaturesResult {
	// Keep the out-of-tree selection toolbar's AI button in sync with the EFFECTIVE
	// flag so it hides on a shared document.
	useEffect(() => {
		assistFlag.set(effectiveAiEnabled);
	}, [effectiveAiEnabled]);

	const getSavedMarkdown = useCallback(() => {
		const shown = getActiveMarkdown();
		const history = getController();
		const saved = history?.getHeldText() ?? history?.getRecordedText() ?? shown;
		return isShownFormOf(shown, saved) ? saved : shown;
	}, [getActiveMarkdown, getController]);

	const aiTransform = useAiTransform({
		documentId: activeDocId,
		getController,
		getDocMarkdown: getActiveMarkdown,
		mode: aiTransformMode,
	});
	const [aiPopover, setAiPopover] = useState<AiPopoverState>({
		open: false,
		selection: null,
	});
	// AI reviewer (plan 011): on the owner's own un-shared doc, the AI leaves real
	// anchored comments through plan 010's primitives (it runs as the owner over
	// their own doc; the no-AI-on-shared gate keeps it off shared docs).
	const aiReview = useAiReview({
		documentId: activeDocId,
		getDocMarkdown: getSavedMarkdown,
		getSourceNodeId: () => getController()?.currentNodeId ?? null,
	});
	const activeDocIdRef = useRef(activeDocId);
	activeDocIdRef.current = activeDocId;
	const isAiEnabledRef = useRef(effectiveAiEnabled);
	useEffect(() => {
		isAiEnabledRef.current = effectiveAiEnabled;
		return () => {
			isAiEnabledRef.current = false;
		};
	}, [effectiveAiEnabled]);
	const savingForReviewRef = useRef(new Set<Id<"documents"> | null>());
	const runReview = aiReview.run;
	const reviewSavedText = useCallback(async () => {
		const saving = savingForReviewRef.current;
		const isWanted = () =>
			activeDocIdRef.current === activeDocId && isAiEnabledRef.current;
		if (!isWanted() || saving.has(activeDocId)) return;
		getController()?.flush({ typedOnly: true });
		const isUnsaved = () => {
			const history = getController();
			return history?.hasQueuedWrites() || history?.hasPendingDraft();
		};
		const deadline = Date.now() + SAVE_WAIT_MS;
		saving.add(activeDocId);
		while (isWanted() && isUnsaved() && Date.now() < deadline) {
			await new Promise((resolve) => window.setTimeout(resolve, 100));
		}
		saving.delete(activeDocId);
		if (!isWanted()) return;
		const history = getController();
		if (isUnsaved() || history?.getHeadNodeId() !== history?.currentNodeId) {
			toast(
				"The review did not start because your text is not saved yet. Check your connection, then try again.",
				"error",
			);
			return;
		}
		if (history && history.getHeldText() !== null) {
			toast(EDIT_FIRST, "info");
			return;
		}
		await runReview();
	}, [activeDocId, getController, runReview]);
	const [assistView, setAssistView] = useState<AssistView>("menu");
	// biome-ignore lint/correctness/useExhaustiveDependencies: another document starts from the menu
	useEffect(() => setAssistView("menu"), [activeDocId]);

	// The feature gate owns review shutdown because it removes the panel while the
	// review hook remains mounted. Record sent uncertainty before a later remount.
	useAiReviewGate(effectiveAiEnabled, aiReview.reset, () =>
		setAssistView("menu"),
	);

	const { reindexDocument } = useRag();

	// Summon the AI transform over the current selection, as a range of the
	// canonical markdown. Preview has no editable selection.
	const summonAiTransform = useCallback(() => {
		if (!effectiveAiEnabled) return;
		if (activeMode === "preview") {
			toast(
				"Preview is read-only. Switch to Rich text, Markdown or Vim, select some text, and try again.",
				"info",
			);
			return;
		}
		if (!activeDocId || !workspace) return;
		const handle = registry.getPrimaryHandle(
			activeDocId,
			workspace.activePaneId,
		);
		if (!handle) return;
		const controller = getController();
		controller?.flush({ typedOnly: true });
		const sourceNodeId =
			controller?.getHeadNodeId() ?? controller?.currentNodeId;
		const sourceMarkdown = handle.getCanonicalMarkdown();
		if (!controller || !sourceNodeId || sourceMarkdown !== getActiveMarkdown())
			return;
		if (controller.getHeldText() !== null) {
			toast(EDIT_FIRST, "info");
			return;
		}

		const caret = handle.exportCaret();
		if (caret.anchor === caret.head) {
			toast("Select some text first, then choose Rewrite.", "info");
			return;
		}
		const range = handle.getMarkdownSelection?.() ?? null;
		if (!range) {
			toast(SELECTION_NOT_FOUND, "info");
			return;
		}
		aiTransform.reset();
		setAiPopover({
			open: true,
			selection: {
				sourceNodeId,
				sourceMarkdown,
				selection: passageIn(sourceMarkdown, range),
				range,
			},
		});
	}, [
		effectiveAiEnabled,
		activeMode,
		activeDocId,
		workspace,
		registry,
		aiTransform,
		getActiveMarkdown,
		getController,
	]);

	// The selection toolbar's AI button (out of tree) summons via this event.
	useEffect(() => {
		const onSummon = () => summonAiTransform();
		window.addEventListener(AI_TRANSFORM_SUMMON_EVENT, onSummon);
		return () =>
			window.removeEventListener(AI_TRANSFORM_SUMMON_EVENT, onSummon);
	}, [summonAiTransform]);

	const runAiTransform = useCallback(
		(req: AiTransformRequest) => {
			void aiTransform.transform({
				instruction: req.instruction,
				instructionLabel: req.instructionLabel,
				snapshot: req.snapshot,
			});
		},
		[aiTransform],
	);

	// "Re-index this draft for search" (Phase C) — chunk + embed via the Next
	// route, persist to Convex. Runs on demand, never per keystroke.
	const handleReindex = useCallback(async () => {
		if (!effectiveAiEnabled || !activeDocId) return;
		const history = getController();
		const currentNodeId = history?.currentNodeId;
		if (!currentNodeId) return;
		const markdown = getSavedMarkdown();
		try {
			await reindexDocument({
				documentId: activeDocId,
				currentNodeId,
				markdown,
			});
			toast("Added. Other drafts can now find this one.", "success");
		} catch (err) {
			toast(`This draft was not added. ${explainAiError(err)}`, "error");
		}
	}, [
		effectiveAiEnabled,
		activeDocId,
		getSavedMarkdown,
		getController,
		reindexDocument,
	]);

	// Open a cited related passage: switch the active pane to that doc, then jump
	// to the passage offset once the editor has mounted + seeded.
	const openRelatedPassage = useCallback(
		(documentId: Id<"documents">, charStart: number) => {
			if (!workspace?.activePaneId) return;
			setPaneDocument(workspace.activePaneId, documentId);
			// Defer the caret jump until the editor for the new doc is mounted.
			let tries = 0;
			const tryJump = () => {
				const handle = registry.getPrimaryHandle(
					documentId,
					workspace.activePaneId,
				);
				if (handle) {
					handle.showRange?.(charStart, charStart);
					handle.focus();
					return;
				}
				if (tries++ < 40) requestAnimationFrame(tryJump);
			};
			requestAnimationFrame(tryJump);
		},
		[workspace, setPaneDocument, registry],
	);

	return {
		aiTransform,
		aiPopover,
		setAiPopover,
		aiReview: { ...aiReview, run: reviewSavedText },
		assistView,
		setAssistView,
		summonAiTransform,
		runAiTransform,
		getSavedMarkdown,
		handleReindex,
		openRelatedPassage,
	};
}
