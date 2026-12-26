import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
	type Backend,
	createDraft,
	limitedBackend,
	OWNER,
} from "./backend.testing";

const VECTOR = new Array(1536).fill(0.1);
const LARGE_TEXT = "x".repeat(480_000);

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

async function largeDocument(
	t: Backend,
	index: number,
): Promise<Id<"documents">> {
	return await t.run((ctx) =>
		ctx.db.insert("documents", {
			userId: OWNER.subject,
			title: `Draft ${index}`,
			markdown: "é".repeat(LARGE_TEXT.length),
			wordCount: 1,
			currentNodeId: `node-${index}`,
			createdAt: index,
			updatedAt: index,
		}),
	);
}

async function acceptAi(t: Backend): Promise<void> {
	await t.withIdentity(OWNER).mutation(api.ai.consent.accept, { version: 1 });
}

describe("search indexing", () => {
	it("drops the vectors of a run once stored, and can index the same text again", async () => {
		vi.useFakeTimers();
		const t = limitedBackend();
		const { documentId, nodeId } = await createDraft(t, "Draft");
		await acceptAi(t);
		const begin = () =>
			t.mutation(internal.ai.runs.begin, {
				userId: OWNER.subject,
				requestId: "index-1",
				kind: "embed",
				documentId,
				sourceNodeId: nodeId,
				sourceHash: "a".repeat(64),
				requestHash: "b".repeat(64),
				expectedSourceMarkdown: "Draft",
				model: "model",
			});
		await begin();
		await t.run(async (ctx) => {
			const run = await ctx.db.query("aiRuns").first();
			if (!run) throw new Error("no run");
			await ctx.db.patch(run._id, {
				status: "succeeded",
				output: JSON.stringify([VECTOR]),
			});
		});
		expect(await begin()).toMatchObject({ replay: true });

		await t.withIdentity(OWNER).mutation(api.embeddings.replaceChunks, {
			documentId,
			embeddedNodeId: nodeId,
			expectedMarkdown: "Draft",
			chunks: [{ charStart: 0, charEnd: 5, text: "Draft", embedding: VECTOR }],
		});
		vi.advanceTimersByTime(1);
		await t.finishInProgressScheduledFunctions();

		expect(
			(await t.run((ctx) => ctx.db.query("aiRuns").first()))?.output,
		).toBeUndefined();
		expect(await begin()).toMatchObject({ replay: false });
	});

	it("clears every stored run of the indexed version, and no run of another one", async () => {
		vi.useFakeTimers();
		const t = limitedBackend();
		const { documentId, nodeId } = await createDraft(t, "Draft");
		await acceptAi(t);
		await t.run(async (ctx) => {
			for (const [index, sourceNodeId] of [
				...Array.from({ length: 12 }, () => nodeId),
				"another-version",
			].entries()) {
				await ctx.db.insert("aiRuns", {
					userId: OWNER.subject,
					requestId: `index-${index}`,
					kind: "embed",
					documentId,
					sourceNodeId,
					sourceHash: "a".repeat(64),
					requestHash: "b".repeat(64),
					model: "model",
					status: "succeeded",
					output: LARGE_TEXT + LARGE_TEXT,
					createdAt: 1,
					updatedAt: 1,
				});
			}
		});

		await t.withIdentity(OWNER).mutation(api.embeddings.replaceChunks, {
			documentId,
			embeddedNodeId: nodeId,
			expectedMarkdown: "Draft",
			chunks: [{ charStart: 0, charEnd: 5, text: "Draft", embedding: VECTOR }],
		});
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		const kept = await t.run(async (ctx) => {
			const sources: string[] = [];
			for await (const run of ctx.db.query("aiRuns"))
				if (run.output !== undefined) sources.push(run.sourceNodeId ?? "");
			return sources;
		});
		expect(kept).toEqual(["another-version"]);
	});

	it("records each page, so the next sweep starts after it", async () => {
		vi.stubEnv("OPENROUTER_API_KEY", "");
		const t = limitedBackend();
		for (let index = 0; index < 20; index += 1) await largeDocument(t, index);
		const seen: number[] = [];
		for (let sweep = 0; sweep < 20; sweep += 1) {
			const { scanned } = await t.action(internal.embeddings.reindexSweep, {});
			seen.push(scanned);
			const state = await t.run((ctx) =>
				ctx.db.query("embeddingHealthState").first(),
			);
			if (state?.hasCompletedSweep) break;
		}
		expect(seen.length).toBeGreaterThan(1);
		expect(seen.reduce((sum, count) => sum + count, 0)).toBe(20);
	});

	it("answers a search whose matches are in many large drafts", async () => {
		const t = limitedBackend();
		await acceptAi(t);
		const ids: Id<"docChunks">[] = [];
		for (let index = 0; index < 20; index += 1) {
			const documentId = await largeDocument(t, index);
			ids.push(
				await t.run((ctx) =>
					ctx.db.insert("docChunks", {
						userId: OWNER.subject,
						documentId,
						charStart: 0,
						charEnd: 1,
						text: "x",
						embedding: VECTOR,
						embeddedNodeId: `node-${index}`,
						updatedAt: index,
					}),
				),
			);
		}
		const rows = await t.query(internal.embeddings.chunkRowsByIds, {
			ids,
			userId: OWNER.subject,
		});
		expect(rows.length).toBeGreaterThan(5);
	});
});

describe("a draft with many large AI results", () => {
	it("can still find the last one and start another", async () => {
		const t = limitedBackend();
		const { documentId, nodeId } = await createDraft(t, "Draft");
		await acceptAi(t);
		for (let index = 0; index < 20; index += 1) {
			await t.run((ctx) =>
				ctx.db.insert("aiRuns", {
					userId: OWNER.subject,
					requestId: `run-${index}`,
					kind: "transform",
					documentId,
					sourceNodeId: nodeId,
					sourceHash: "a".repeat(64),
					requestHash: "b".repeat(64),
					model: "model",
					status: "succeeded",
					output: LARGE_TEXT + LARGE_TEXT,
					acknowledgedAt: index,
					createdAt: index,
					updatedAt: index,
				}),
			);
		}
		expect(
			await t.withIdentity(OWNER).query(api.ai.runs.latestRecoverable, {
				documentId,
				kind: "transform",
			}),
		).toBeNull();
		expect(
			await t.mutation(internal.ai.runs.begin, {
				userId: OWNER.subject,
				requestId: "next",
				kind: "transform",
				documentId,
				sourceNodeId: nodeId,
				sourceHash: "a".repeat(64),
				requestHash: "b".repeat(64),
				expectedSourceMarkdown: "Draft",
				model: "model",
			}),
		).toMatchObject({ replay: false });
	});
});
