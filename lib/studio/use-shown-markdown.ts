"use client";

import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useDebouncedCallback } from "use-debounce";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";

export type ShownMarkdownArgs = {
	activeDocId: Id<"documents"> | null;
	workspace: WorkspaceState | null;
	registry: DocumentModelRegistry;
	syncedMarkdown: string;
	isShown: boolean;
};

export function useShownMarkdown({
	activeDocId,
	workspace,
	registry,
	syncedMarkdown,
	isShown,
}: ShownMarkdownArgs): {
	markdown: string;
	getHandle: () => EditorHandle | null;
	refresh: () => void;
} {
	const [markdown, setMarkdown] = useState("");
	const syncedMarkdownRef = useRef(syncedMarkdown);
	syncedMarkdownRef.current = syncedMarkdown;

	const getHandle = useCallback((): EditorHandle | null => {
		if (!activeDocId || !workspace) return null;
		return (
			registry.getPrimaryHandle(activeDocId, workspace.activePaneId) ?? null
		);
	}, [activeDocId, workspace, registry]);

	const refresh = useCallback(() => {
		setMarkdown(
			getHandle()?.getCanonicalMarkdown() ?? syncedMarkdownRef.current,
		);
	}, [getHandle]);
	const hasUnreportedEdit = useCallback(
		() => getHandle()?.hasUnreportedEdit?.() ?? false,
		[getHandle],
	);
	const refreshSoon = useDebouncedCallback((signal: string) => {
		if (hasUnreportedEdit()) refreshSoon(signal);
		else refresh();
	}, 250);

	useLayoutEffect(() => {
		if (isShown) refresh();
	}, [isShown, refresh]);
	useEffect(() => {
		if (!isShown) return;
		if (!hasUnreportedEdit()) refresh();
		refreshSoon(syncedMarkdown);
		return () => refreshSoon.cancel();
	}, [isShown, syncedMarkdown, hasUnreportedEdit, refresh, refreshSoon]);

	return { markdown, getHandle, refresh };
}
