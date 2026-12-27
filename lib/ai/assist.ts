import type { ActionId } from "@/lib/keyboard/actions";

export const ASSIST_FOCUS_ID = "assist-focus";

export function showsInDraft(id: ActionId): boolean {
	return (
		id === "ai-transform" ||
		id === "ai-alternatives" ||
		id.startsWith("lab-trim-")
	);
}
