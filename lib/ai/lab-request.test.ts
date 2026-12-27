import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { explainAiError } from "./explain-error";
import {
	type LabBaseArgs,
	type LabRequestDeps,
	runLabRequest,
} from "./lab-request";
import { AiRequestOwner, sha256Text } from "./request-owner";

const documentId = "doc1" as Id<"documents">;

function deps(overrides: Partial<LabRequestDeps> = {}): LabRequestDeps {
	return {
		owner: new AiRequestOwner(),
		documentId,
		currentDocumentId: () => documentId,
		source: async () => ({
			sourceNodeId: "n1",
			markdown: "Draft.",
			saved: "Draft.",
		}),
		latestRun: async () => null,
		acknowledge: vi.fn(async () => true),
		...overrides,
	};
}

describe("a Lab request", () => {
	it("sends the synced head and the text's hash, then claims the result", async () => {
		const d = deps();
		const call = vi.fn(async () => ({ cuts: [] }));
		const outcome = await runLabRequest(d, call);
		expect(outcome).toEqual({
			status: "done",
			result: { cuts: [] },
			source: { sourceNodeId: "n1", markdown: "Draft.", saved: "Draft." },
		});
		const [args] = call.mock.calls[0] as unknown as [Record<string, unknown>];
		expect(args).toMatchObject({
			documentId,
			sourceNodeId: "n1",
			platform: "web",
			traceContent: true,
		});
		expect(args.sourceHash).toMatch(/^[0-9a-f]{64}$/);
		expect(d.acknowledge).toHaveBeenCalledWith(args.requestId);
		expect(d.owner.currentRequestId()).toBeNull();
	});

	it("sends the text on screen only when it is not the saved text", async () => {
		const call = vi.fn(async (_: LabBaseArgs) => ({ cuts: [] }));
		await runLabRequest(deps(), call);
		const source = { sourceNodeId: "n1", markdown: "_A_", saved: "*A*" };
		await runLabRequest(deps({ source: async () => source }), call);
		const [same, other] = call.mock.calls.map(([args]) => args);
		expect(same).not.toHaveProperty("shown");
		expect(other).toMatchObject({
			sourceHash: await sha256Text("*A*"),
			shown: "_A_",
		});
	});

	it("shows nothing when the writer moved to another document meanwhile", async () => {
		let current: string | null = documentId;
		const d = deps({ currentDocumentId: () => current });
		const outcome = await runLabRequest(d, async () => {
			current = "doc2";
			return { cuts: [{ from: 0, to: 1, reason: "" }] };
		});
		expect(outcome).toEqual({ status: "stale" });
		expect(d.acknowledge).not.toHaveBeenCalled();
	});

	it("shows nothing once superseded, even if the call then fails", async () => {
		const d = deps();
		const outcome = await runLabRequest(d, async () => {
			d.owner.supersede();
			throw new Error("network");
		});
		expect(outcome).toEqual({ status: "stale" });
	});

	it.each([
		{ status: "provider_started", acknowledged: true, claims: 0 },
		{ status: "outcome_unknown", acknowledged: true, claims: 0 },
		{ status: "succeeded", acknowledged: false, claims: 1 },
	])("sends nothing while an earlier $status run cannot be cleared", async ({
		status,
		acknowledged,
		claims,
	}) => {
		const acknowledge = vi.fn(async () => acknowledged);
		const call = vi.fn();
		const outcome = await runLabRequest(
			deps({
				latestRun: async () => ({ requestId: "old", status }),
				acknowledge,
			}),
			call,
		);
		expect(outcome).toEqual({
			status: "failed",
			message:
				"Assist is still working on this document. If it never finishes, you can start again about half an hour after it began.",
		});
		expect(acknowledge).toHaveBeenCalledTimes(claims);
		expect(call).not.toHaveBeenCalled();
	});

	it("clears a finished earlier Lab run", async () => {
		const finished = deps({
			latestRun: async () => ({ requestId: "old", status: "succeeded" }),
		});
		await runLabRequest(finished, async () => ({ alternatives: [] }));
		expect(finished.acknowledge).toHaveBeenNthCalledWith(1, "old");
	});

	it("fails when the result cannot be claimed or the source cannot be read", async () => {
		const unclaimed = deps({ acknowledge: async () => false });
		expect(await runLabRequest(unclaimed, async () => ({}))).toEqual({
			status: "failed",
			message: "The result could not be loaded. Try again.",
		});
		const unsynced = deps({ source: async () => ({ error: "Not synced." }) });
		const call = vi.fn();
		expect(await runLabRequest(unsynced, call)).toEqual({
			status: "failed",
			message: "Not synced.",
		});
		expect(call).not.toHaveBeenCalled();
	});

	it("explains the server's refusals in words the writer can act on", async () => {
		const refused = (code: string, message = "server words") =>
			new ConvexError({ code, message });
		expect(explainAiError(refused("document_changed"))).toBe(
			"The document changed while the request started. Try again.",
		);
		expect(explainAiError(refused("ai_rate_limited"))).toBe(
			"Too many requests. Wait a minute and try again.",
		);
		expect(explainAiError(refused("ai_credential_required"))).toBe(
			"Assist needs your OpenRouter key. Add it, then try again.",
		);
		expect(
			explainAiError(refused("ai_text_too_long", "Try a shorter draft.")),
		).toBe("Try a shorter draft.");
		expect(explainAiError(new Error("socket"))).toBe(
			"Assist could not finish. Try again.",
		);
		const outcome = await runLabRequest(deps(), async () => {
			throw refused("document_shared");
		});
		expect(outcome).toEqual({
			status: "failed",
			message: "Assist is off on shared documents.",
		});
	});
});
