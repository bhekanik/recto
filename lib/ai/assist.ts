import type { ActionId } from "@/lib/keyboard/actions";

/** Where focus returns when the key dialog closes over the Assist panel. */
export const ASSIST_FOCUS_ID = "assist-focus";

/** Actions whose result shows in the draft, which the panel covers on a phone. */
export function showsInDraft(id: ActionId): boolean {
	return (
		id === "ai-transform" ||
		id === "ai-alternatives" ||
		id.startsWith("lab-trim-")
	);
}
