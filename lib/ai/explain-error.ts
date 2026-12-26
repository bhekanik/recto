import * as z from "zod/v4-mini";

import { PASSAGE_TOO_LONG } from "@/convex/ai/errors";

export const ASSIST_STILL_RUNNING =
	"Assist is still working on this document. If it never finishes, you can start again about half an hour after it began.";

/** A request failed for want of a usable key: the Studio opens the key dialog. */
export const ASSIST_KEY_NEEDED_EVENT = "recto:assist-key-needed";

/**
 * The server's refusals, in words the writer can act on (the Mac's
 * `AIClient.explain`). The server's own message never shows: it names requests,
 * providers and nodes. The one exception is a text that is too long: there the
 * server writes for the writer, because only it knows which text was too long.
 */
export function explainAiCode(code: string | undefined): string {
	switch (code) {
		case "ai_consent_required":
			return "Turn on Assist again, then try again.";
		case "ai_credential_required":
			window.dispatchEvent(new Event(ASSIST_KEY_NEEDED_EVENT));
			return "Assist needs your OpenRouter key. Add it, then try again.";
		case "ai_credential_unreadable":
			window.dispatchEvent(new Event(ASSIST_KEY_NEEDED_EVENT));
			return "Your saved OpenRouter key can no longer be read. Add it again, then try again.";
		case "ai_rate_limited":
			return "Too many requests. Wait a minute and try again.";
		case "ai_text_too_long":
			return PASSAGE_TOO_LONG;
		case "document_changed":
			return "The document changed while the request started. Try again.";
		case "document_not_found":
			return "This document is no longer available.";
		case "document_shared":
			return "Assist is off on shared documents.";
		case "request_in_progress":
		case "request_outcome_unknown":
			return ASSIST_STILL_RUNNING;
		case "unauthenticated":
			return "Sign in again to use Assist.";
		default:
			return "Assist could not finish. Try again.";
	}
}

const refusalSchema = z.object({
	data: z.object({ code: z.string(), message: z.optional(z.string()) }),
});

export function aiErrorCode(error: unknown): string | undefined {
	return refusalSchema.safeParse(error).data?.data.code;
}

export function explainAiError(error: unknown): string {
	const refusal = refusalSchema.safeParse(error).data?.data;
	if (refusal?.code === "ai_text_too_long" && refusal.message) {
		return refusal.message;
	}
	return explainAiCode(refusal?.code);
}
