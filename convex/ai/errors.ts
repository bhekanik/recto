import { ConvexError } from "convex/values";
import { z } from "zod";

export type AiErrorCode =
	| "account_deletion_in_progress"
	| "ai_consent_required"
	| "ai_credential_refused"
	| "ai_credential_required"
	| "ai_credit_required"
	| "ai_provider_unavailable"
	| "ai_rate_limited"
	| "ai_request_invalid"
	| "ai_request_refused"
	| "ai_text_too_long"
	| "document_changed"
	| "document_not_found"
	| "document_shared"
	| "invalid_argument"
	| "request_conflict"
	| "request_in_progress"
	| "request_outcome_unknown"
	| "unauthenticated";

export const PASSAGE_TOO_LONG =
	"This passage is too long to rewrite in one go, so nothing was changed. Select a shorter passage and try again.";
export const DRAFT_TOO_LONG =
	"The reply was too long to finish, so nothing from it was used. Try again with a shorter draft.";

export function aiError(code: AiErrorCode, message: string): never {
	throw new ConvexError({ code, message });
}

const errorDataSchema = z.object({
	data: z.object({ code: z.string(), message: z.string().optional() }),
});

export function errorCode(error: Error): string {
	return (
		errorDataSchema.safeParse(error).data?.data.code ?? "ai_provider_failed"
	);
}

export function isTextTooLong(error: Error): boolean {
	return errorCode(error) === "ai_text_too_long";
}

export function errorMessage(error: Error): string {
	return errorDataSchema.safeParse(error).data?.data.message ?? error.message;
}

export function httpStatusForAiError(error: Error): number {
	switch (errorCode(error)) {
		case "unauthenticated":
			return 401;
		case "document_not_found":
			return 404;
		case "ai_rate_limited":
			return 429;
		case "invalid_argument":
		case "ai_request_invalid":
			return 400;
		case "ai_text_too_long":
			return 413;
		case "account_deletion_in_progress":
		case "ai_consent_required":
		case "ai_credential_refused":
		case "ai_credential_required":
		case "ai_credit_required":
		case "ai_request_refused":
		case "document_shared":
			return 403;
		case "document_changed":
		case "request_conflict":
		case "request_in_progress":
		case "request_outcome_unknown":
			return 409;
		default:
			return 503;
	}
}
