import type { Id } from "@/convex/_generated/dataModel";
import { ASSIST_STILL_RUNNING, explainAiError } from "./explain-error";
import { type AiRequestOwner, sha256Text } from "./request-owner";

/** The synced draft a Lab pass reads: the server's head and its text. */
export type LabSource = {
	sourceNodeId: string;
	markdown: string;
	saved: string;
};

/** What every `ai/lab:*` action takes besides its own arguments. */
export type LabBaseArgs = {
	requestId: string;
	documentId: Id<"documents">;
	sourceNodeId: string;
	sourceHash: string;
	shown?: string;
	platform: string;
	traceContent: boolean;
};

export type LabOutcome<T> =
	| { status: "done"; result: T; source: LabSource }
	| { status: "failed"; message: string }
	/** Superseded: another document, or the hook went away. Show nothing. */
	| { status: "stale" };

type LeftoverRun = { requestId: string; status: string } | null;

export type LabRequestDeps = {
	owner: AiRequestOwner;
	documentId: Id<"documents">;
	/** The document the Studio shows now, read when each step returns. */
	currentDocumentId: () => string | null;
	/** Push the writer's edits and name the synced head, or say why not. */
	source: (signal: AbortSignal) => Promise<LabSource | { error: string }>;
	latestRun: () => Promise<LeftoverRun>;
	acknowledge: (requestId: string) => Promise<boolean>;
};

const UNCLAIMED = "The result could not be loaded. Try again.";

/**
 * One Lab request on the transform's lifecycle, as the Mac's `AIClient` runs
 * it: own the request before anything yields, read the synced source, clear a
 * leftover Lab run (a Lab result is only a proposal, so acknowledging one
 * loses nothing), send, then acknowledge so the result is this client's to
 * show. A request superseded at any step returns `stale` and nothing of it
 * may show.
 */
export async function runLabRequest<T>(
	deps: LabRequestDeps,
	call: (args: LabBaseArgs, source: LabSource) => Promise<T>,
): Promise<LabOutcome<T>> {
	const { owner, documentId } = deps;
	const ticket = owner.begin(documentId);
	const current = () => owner.isCurrent(ticket, deps.currentDocumentId());
	const fail = (message: string): LabOutcome<T> => {
		owner.finish(ticket);
		return { status: "failed", message };
	};
	try {
		const source = await deps.source(ticket.controller.signal);
		if (!current()) return { status: "stale" };
		if ("error" in source) return fail(source.error);
		const leftover = await deps.latestRun();
		if (!current()) return { status: "stale" };
		if (leftover) {
			if (
				leftover.status === "reserved" ||
				leftover.status === "provider_started" ||
				leftover.status === "outcome_unknown"
			)
				return fail(ASSIST_STILL_RUNNING);
			const cleared = await deps.acknowledge(leftover.requestId);
			if (!current()) return { status: "stale" };
			if (!cleared) return fail(ASSIST_STILL_RUNNING);
		}
		const sourceHash = await sha256Text(source.saved);
		if (!current() || !owner.markSent(ticket)) return { status: "stale" };
		const result = await call(
			{
				requestId: ticket.requestId,
				documentId,
				sourceNodeId: source.sourceNodeId,
				sourceHash,
				...(source.markdown === source.saved ? {} : { shown: source.markdown }),
				platform: "web",
				traceContent: true,
			},
			source,
		);
		if (!current()) return { status: "stale" };
		const acknowledged = await deps.acknowledge(ticket.requestId);
		if (!current()) return { status: "stale" };
		if (!acknowledged) return fail(UNCLAIMED);
		owner.finish(ticket);
		return { status: "done", result, source };
	} catch (error) {
		if (!current()) return { status: "stale" };
		return fail(explainAiError(error));
	}
}
