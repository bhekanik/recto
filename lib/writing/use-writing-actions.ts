"use client";

import { useCallback } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { SELECTION_NOT_FOUND } from "@/lib/editor/handle";
import type { HistoryController } from "@/lib/history/use-document-history";
import type { Mode } from "@/lib/modes/types";
import { toast } from "@/lib/ui/toast";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import { ghostContaining, ghosting, reviving } from "./edits";
import {
	emptyWritingState,
	validateWritingState,
	writingStateFor,
} from "./state";

type Deps = {
	registry: DocumentModelRegistry;
	activeDocId: Id<"documents"> | null;
	activePaneId: string | null;
	activeMode: Mode;
	getController: () => HistoryController | null;
};

/**
 * Ghost or revive on the web, recorded on one history node like the Mac. The
 * range is exact, or the command refuses.
 */
export function useWritingActions({
	registry,
	activeDocId,
	activePaneId,
	activeMode,
	getController,
}: Deps) {
	const toggleGhost = useCallback(() => {
		if (!activeDocId || activeMode === "preview") {
			toast(
				"Preview is read-only. Switch to Rich text, Markdown or Vim to leave text out.",
				"info",
			);
			return;
		}
		const handle = registry.getPrimaryHandle(activeDocId, activePaneId);
		const controller = getController();
		if (!handle || !controller) return;
		controller.flush();
		const markdown = handle.getCanonicalMarkdown();
		const { anchor, head } = handle.exportCaret();
		const selection = handle.getMarkdownSelection?.() ?? null;
		if (!selection && anchor !== head) {
			toast(SELECTION_NOT_FOUND, "info");
			return;
		}
		const current =
			writingStateFor(markdown, controller) ?? emptyWritingState();
		const ghost = selection && ghostContaining(current, selection.from);
		const next =
			ghost && selection.to <= ghost.location + ghost.length
				? reviving(current, ghost.id)
				: selection &&
					ghosting(current, selection.from, selection.to, () =>
						crypto.randomUUID(),
					);
		if (!next) {
			toast(
				"Select the text to ghost, or put the caret in a ghost to revive it.",
				"info",
			);
			return;
		}
		controller.commitWriting(
			JSON.stringify(validateWritingState(next, markdown)),
		);
	}, [registry, activeDocId, activePaneId, activeMode, getController]);

	return { toggleGhost };
}
