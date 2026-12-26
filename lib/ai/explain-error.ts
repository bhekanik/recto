import { ConvexError } from "convex/values";

export const ASSIST_STILL_RUNNING =
	"Assist is still working on this document. If it never finishes, you can start again about half an hour after it began.";

/** A request failed for want of a usable key: the Studio opens the key dialog. */
export const ASSIST_KEY_NEEDED_EVENT = "recto:assist-key-needed";

/**
 * The server's refusals, in words the writer can act on (the Mac's
 * `AIClient.explain`). The server's own message never shows: it names requests,
 * providers and nodes.
 */
export function explainAiCode(code: unknown): string {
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

export function aiErrorCode(error: unknown): unknown {
	const data: unknown = error instanceof ConvexError ? error.data : null;
	return typeof data === "object" && data !== null && "code" in data
		? data.code
		: undefined;
}

export function explainAiError(error: unknown): string {
	return explainAiCode(aiErrorCode(error));
}
