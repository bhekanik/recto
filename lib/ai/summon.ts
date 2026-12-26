/**
 * Editor-agnostic "summon the AI transform over the current selection" signal
 * (plan 009), mirroring lib/editor/format.ts's dispatchFormat pattern. The
 * selection toolbar (mounted outside the React settings provider via a Milkdown
 * plugin view) fires this; studio-shell listens and opens the popover.
 *
 * `assistFlag` tells the selection toolbar, which mounts outside the studio's
 * React tree, whether to offer Rewrite. The studio keeps it in sync.
 */

import { createSharedFlag } from "@/lib/editor/shared-flag";

export const AI_TRANSFORM_SUMMON_EVENT = "recto:ai-transform";

export const assistFlag = createSharedFlag();

/** Ask the active editor's host to open the AI transform over the selection. */
export function dispatchAiTransform(): void {
	window.dispatchEvent(new CustomEvent(AI_TRANSFORM_SUMMON_EVENT));
}
