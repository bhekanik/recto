"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

import type { Id } from "@/convex/_generated/dataModel";
import type { HistoryController } from "@/lib/history/use-document-history";
import type { Mode } from "@/lib/modes/types";
import { useOverflowMoves } from "@/lib/overflow/use-overflow-moves";
import type { OverflowNotes } from "@/lib/overflow/use-overflow-notes";
import {
	type UseAiFeaturesResult,
	useAiFeatures,
} from "@/lib/studio/use-ai-features";
import type { AiTransformMode } from "@/lib/studio/use-studio-settings";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";
import { useAlternatives } from "@/lib/writing/use-alternatives";
import { useLab } from "@/lib/writing/use-lab";
import { useWritingActions } from "@/lib/writing/use-writing-actions";

export type StudioToolsApi = {
	ai: UseAiFeaturesResult;
	overflowMoves: ReturnType<typeof useOverflowMoves>;
	alternatives: ReturnType<typeof useAlternatives>;
	lab: ReturnType<typeof useLab>;
	writingActions: ReturnType<typeof useWritingActions>;
};

export type StudioToolsBridgeProps = {
	activeDocId: Id<"documents"> | null;
	workspace: WorkspaceState | null;
	registry: DocumentModelRegistry;
	activeMode: Mode;
	effectiveAiEnabled: boolean;
	activeDocIsOwned: boolean;
	aiTransformMode: AiTransformMode;
	projectionGeneration: string | null;
	getActiveMarkdown: () => string;
	getController: () => HistoryController | null;
	setPaneDocument: (paneId: string, documentId: Id<"documents"> | null) => void;
	overflowNotes: OverflowNotes;
	isMobile: boolean;
	apiRef: React.MutableRefObject<StudioToolsApi | null>;
	onStateChange: (api: StudioToolsApi) => void;
};

function sameSnapshot(a: StudioToolsApi | null, b: StudioToolsApi): boolean {
	if (!a) return false;
	return (
		a.ai.aiTransform.state === b.ai.aiTransform.state &&
		a.ai.aiPopover === b.ai.aiPopover &&
		a.ai.aiReview.state === b.ai.aiReview.state &&
		a.ai.aiReview.ready === b.ai.aiReview.ready &&
		a.ai.aiReview.summary === b.ai.aiReview.summary &&
		a.ai.aiReview.error === b.ai.aiReview.error &&
		a.ai.assistView === b.ai.assistView &&
		a.alternatives.targets === b.alternatives.targets &&
		a.alternatives.revision === b.alternatives.revision &&
		a.alternatives.previewGroupId === b.alternatives.previewGroupId &&
		a.alternatives.previewShownId === b.alternatives.previewShownId &&
		a.lab.busy === b.lab.busy &&
		a.lab.proposal === b.lab.proposal &&
		a.lab.review === b.lab.review &&
		a.lab.rewriteIssue === b.lab.rewriteIssue &&
		a.lab.recallRewrites === b.lab.recallRewrites &&
		a.lab.isCurrentRewrite === b.lab.isCurrentRewrite &&
		a.lab.applyRewrite === b.lab.applyRewrite &&
		a.lab.suggest === b.lab.suggest
	);
}

export function StudioToolsBridge({
	activeDocId,
	workspace,
	registry,
	activeMode,
	effectiveAiEnabled,
	activeDocIsOwned,
	aiTransformMode,
	projectionGeneration,
	getActiveMarkdown,
	getController,
	setPaneDocument,
	overflowNotes,
	isMobile,
	apiRef,
	onStateChange,
}: StudioToolsBridgeProps) {
	const ai = useAiFeatures({
		activeDocId,
		workspace,
		registry,
		activeMode,
		effectiveAiEnabled,
		aiTransformMode,
		getActiveMarkdown,
		getController,
		setPaneDocument,
	});

	const overflowMoves = useOverflowMoves({
		registry,
		activeDocId,
		activePaneId: workspace?.activePaneId ?? null,
		activeMode,
		getController,
		notes: overflowNotes,
	});

	const alternatives = useAlternatives({
		registry,
		activeDocId,
		activePaneId: workspace?.activePaneId ?? null,
		activeMode,
		getController,
	});

	const wordingsOpen = activeDocIsOwned && alternatives.targets !== null;
	const showPassageRef = useRef(alternatives.showPassage);
	showPassageRef.current = alternatives.showPassage;
	useEffect(() => {
		if (isMobile && wordingsOpen) showPassageRef.current();
	}, [isMobile, wordingsOpen]);

	const lab = useLab({
		registry,
		activeDocId,
		activePaneId: workspace?.activePaneId ?? null,
		activeMode,
		enabled: effectiveAiEnabled && activeDocIsOwned,
		projectionGeneration,
		getController,
		alternatives,
	});

	const writingActions = useWritingActions({
		registry,
		activeDocId,
		activePaneId: workspace?.activePaneId ?? null,
		activeMode,
		getController,
	});

	const api: StudioToolsApi = {
		ai,
		overflowMoves,
		alternatives,
		lab,
		writingActions,
	};
	const publishedRef = useRef<StudioToolsApi | null>(null);
	const onStateChangeRef = useRef(onStateChange);
	onStateChangeRef.current = onStateChange;

	useLayoutEffect(() => {
		apiRef.current = api;
		if (!sameSnapshot(publishedRef.current, api)) {
			publishedRef.current = api;
			onStateChangeRef.current(api);
		}
	});

	return null;
}
