"use client";

import { useCallback, useMemo, useRef } from "react";

import { extractOutline, type OutlineHeading } from "@/lib/outline/extract";
import { scrollRootToHeadingIndex } from "@/lib/outline/scroll-to-heading";

import { type ShownMarkdownArgs, useShownMarkdown } from "./use-shown-markdown";

export type UseOutlineResult = {
	outline: OutlineHeading[];
	jumpToHeading: (index: number) => void;
};

/**
 * Document outline (plan 005), read from the live text while the outline panel
 * or the headings palette shows it, so typing stays off the parse hot path (D3).
 * Exposes the extracted outline and a heading-jump that scrolls the rendered DOM
 * and best-effort moves the caret.
 */
export function useOutline(source: ShownMarkdownArgs): UseOutlineResult {
	const { activeDocId, workspace } = source;
	const { markdown, getHandle } = useShownMarkdown(source);
	const outline = useMemo(() => extractOutline(markdown), [markdown]);
	const outlineRef = useRef(outline);
	outlineRef.current = outline;

	const jumpToHeading = useCallback(
		(index: number) => {
			if (!activeDocId || !workspace) return;
			const handle = getHandle();
			// Scroll (works in rich/preview via rendered <hN> elements under the root).
			let root = handle?.getRootElement() ?? null;
			// Preview mode registers no handle — reach the active pane's preview DOM (D1a).
			if (!root) {
				root =
					document.querySelector<HTMLElement>(
						`[data-pane-id="${workspace.activePaneId}"] .recto-preview`,
					) ?? document.querySelector<HTMLElement>(".recto-preview");
			}
			scrollRootToHeadingIndex(root, index);
			// Focusing scrolls CM to the caret.
			const h = outlineRef.current[index];
			if (handle && h) {
				handle.importMarkdownCaret?.(handle.getCanonicalMarkdown(), h.offset);
				handle.focus();
			}
		},
		[activeDocId, workspace, getHandle],
	);

	return { outline, jumpToHeading };
}
