import type { EditorHandle } from "@/lib/editor/handle";
import type { HistoryController } from "@/lib/history/use-document-history";
import { isShownFormOf } from "@/lib/markdown/normalize";
import { EDIT_FIRST } from "./held-text";
import type { LabSource } from "./lab-request";

export const SWITCH_MODE =
	"Preview is read-only. Switch to Rich text, Markdown or Vim to use Assist.";
export const NOT_SYNCED =
	"The draft has not finished syncing. Try again in a moment.";
export const NEEDS_EDIT =
	"Assist cannot read this draft until you edit it once. Change a word, then try again.";
export const SYNC_WAIT_MS = 5_000;

export const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

type OpenDraft = {
	handle: Pick<EditorHandle, "getCanonicalMarkdown">;
	controller: Pick<
		HistoryController,
		| "flush"
		| "getHeadNodeId"
		| "getHeldText"
		| "getRecordedText"
		| "hasPendingWrites"
		| "hasQueuedWrites"
	>;
};

export async function readSyncedSource(
	resolve: () => OpenDraft | null,
	signal: AbortSignal,
	{ storesAnswer = false } = {},
): Promise<LabSource | { error: string }> {
	if (!resolve()) return { error: SWITCH_MODE };
	const deadline = Date.now() + SYNC_WAIT_MS;
	while (!signal.aborted) {
		const target = resolve();
		if (!target) break;
		const { handle, controller } = target;
		const isSaving = () =>
			controller.hasPendingWrites || controller.hasQueuedWrites();
		if (!isSaving()) controller.flush({ typedOnly: true });
		const sourceNodeId = controller.getHeadNodeId();
		if (sourceNodeId && !isSaving()) {
			const markdown = handle.getCanonicalMarkdown();
			const held = controller.getHeldText();
			if (storesAnswer && held !== null) return { error: EDIT_FIRST };
			const saved = held ?? controller.getRecordedText();
			return saved !== null && isShownFormOf(markdown, saved)
				? { sourceNodeId, markdown, saved }
				: { error: NEEDS_EDIT };
		}
		if (Date.now() >= deadline) break;
		await sleep(100);
	}
	return { error: NOT_SYNCED };
}
