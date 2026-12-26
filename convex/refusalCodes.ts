/**
 * Refusal codes for errors the server decides deterministically. Clients use
 * the code (not the message) to tell "retrying the same call can never
 * succeed" apart from transient rejections such as an exhausted OCC retry,
 * which Convex surfaces as plain errors and which are safe to retry.
 */
export type RefusalCode =
	| "invalid_argument"
	| "unauthenticated"
	| "not_found"
	| "unknown_node"
	| "too_large"
	| "parent_mismatch"
	| "review_full"
	| "comments_full"
	| "review_history_too_long";

export const HEAD_ON_SUGGESTION = {
	code: "too_large",
	message:
		"That version is a suggestion. Accept it in the review to add it to the draft.",
} as const;

/**
 * Codes a client may treat as terminal (retrying the identical call can never
 * succeed). `unauthenticated` is deliberately absent: a 60-second Clerk token
 * can expire between queued jobs, so an outbox re-authenticates and retries.
 * `review_full` ends when the document's owner accepts or rejects, and
 * `comments_full` when somebody deletes comments.
 */
export const TERMINAL_REFUSAL_CODES: ReadonlySet<RefusalCode> = new Set([
	"invalid_argument",
	"not_found",
	"unknown_node",
	"too_large",
	"parent_mismatch",
	"review_history_too_long",
]);
