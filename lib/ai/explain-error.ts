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
export function explainAiCode(
	code: string | undefined,
	otherwise = "Assist could not finish. Try again.",
): string {
	switch (code) {
		case "ai_consent_required":
			return "Turn on Assist again, then try again.";
		case "ai_credential_required":
			window.dispatchEvent(new Event(ASSIST_KEY_NEEDED_EVENT));
			return "Assist needs your OpenRouter key. Add it, then try again.";
		case "ai_credential_refused":
			window.dispatchEvent(new Event(ASSIST_KEY_NEEDED_EVENT));
			return "OpenRouter refused your key. Replace it, then try again.";
		case "ai_credit_required":
			return "Your OpenRouter account has no credit left. Add credit there, then try again.";
		case "ai_provider_unavailable":
			return "OpenRouter could not answer. Try again in a minute.";
		case "ai_request_invalid":
			return "OpenRouter did not accept this request. The same request will fail again. A shorter passage may work.";
		case "ai_request_refused":
			return "OpenRouter blocked this request. Your key may be over its limit, or the text may break a content rule.";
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
			return otherwise;
	}
}

type RefusalData = { code: string; message?: string };

function parseRefusalData(error: unknown): RefusalData | null {
	if (
		typeof error !== "object" ||
		error === null ||
		Array.isArray(error) ||
		!Object.hasOwn(error, "data")
	) {
		return null;
	}
	const data = (error as { data: unknown }).data;
	if (typeof data !== "object" || data === null || Array.isArray(data)) {
		return null;
	}
	const { code, message } = data as { code?: unknown; message?: unknown };
	if (typeof code !== "string") return null;
	if (message !== undefined && typeof message !== "string") return null;
	return { code, message };
}

export function aiErrorCode(error: unknown): string | undefined {
	return parseRefusalData(error)?.code;
}

export function explainAiError(error: unknown): string {
	const refusal = parseRefusalData(error);
	if (refusal?.code === "ai_text_too_long" && refusal.message) {
		return refusal.message;
	}
	return explainAiCode(refusal?.code);
}
