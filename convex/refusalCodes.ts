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
	| "parent_mismatch";

/**
 * Codes a client may treat as terminal (retrying the identical call can never
 * succeed). `unauthenticated` is deliberately absent: a 60-second Clerk token
 * can expire between queued jobs, so an outbox re-authenticates and retries.
 */
export const TERMINAL_REFUSAL_CODES: ReadonlySet<RefusalCode> = new Set([
	"invalid_argument",
	"not_found",
	"unknown_node",
	"too_large",
	"parent_mismatch",
]);
