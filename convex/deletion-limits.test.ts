import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
	type Backend,
	COMMENTER,
	comment,
	createDraft,
	limitedBackend,
	OWNER,
	STRANGER,
	SUGGESTER,
} from "./backend.testing";

const ALMOST_1_MIB = "x".repeat(1_040_000);
const LARGE_ROWS = 9;
const WELL_UNDER_THE_LIMIT = {
	bytesRead: 12 * 1024 * 1024,
	bytesWritten: 12 * 1024 * 1024,
};
const HOUR_MS = 60 * 60 * 1000;

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

async function addLargeRows(
	t: Backend,
	documentId: Id<"documents">,
	nodeId: string,
): Promise<void> {
	for (let index = 0; index < LARGE_ROWS; index += 1) {
		await t.run(async (ctx) => {
			await ctx.db.insert("aiRuns", {
				userId: OWNER.subject,
				requestId: `run-${index}`,
				kind: "embed",
				documentId,
				sourceNodeId: nodeId,
				sourceHash: "hash",
				requestHash: "hash",
				model: "model",
				status: "succeeded",
				output: ALMOST_1_MIB,
				createdAt: index,
				updatedAt: index,
			});
			await ctx.db.insert("comments", {
				documentId,
				authorUserId: COMMENTER.subject,
				authorName: "Reviewer",
				anchor: comment(),
				body: ALMOST_1_MIB,
				resolved: false,
				createdAt: index,
			});
			await ctx.db.insert("docNodes", {
				documentId,
				nodeId: `large-${index}`,
				parentNodeId: nodeId,
				patch: ALMOST_1_MIB,
				selection: null,
				origin: "device",
				createdAt: index,
			});
		});
	}
}

async function rowsLeft(t: Backend): Promise<number> {
	return await t.run(async (ctx) => {
		const rows = await Promise.all([
			ctx.db.query("documents").first(),
			ctx.db.query("docNodes").first(),
			ctx.db.query("comments").first(),
			ctx.db.query("aiRuns").first(),
			ctx.db.query("documentShares").first(),
			ctx.db.query("aiDocumentDeletions").first(),
		]);
		return rows.filter((row) => row !== null).length;
	});
}

async function repeat(
	step: () => Promise<{ done: boolean; deleted: number }>,
): Promise<void> {
	for (let pass = 0; pass < 100; pass += 1) {
		const { done, deleted } = await step();
		if (done) return;
		expect(deleted).toBeGreaterThan(0);
	}
	throw new Error("The deletion did not finish");
}

describe("a deletion that meets rows of almost 1 MiB", () => {
	it("empties a deleted document, and does nothing the second time", async () => {
		const t = limitedBackend(WELL_UNDER_THE_LIMIT);
		const { documentId, nodeId } = await createDraft(t, "Draft");
		await addLargeRows(t, documentId, nodeId);
		await t.withIdentity(OWNER).mutation(api.documents.remove, { documentId });
		const cleanup = () =>
			t.mutation(internal.documentCleanup.run, { documentId });

		await repeat(cleanup);
		expect(await rowsLeft(t)).toBe(0);
		expect(await cleanup()).toEqual({ done: true, deleted: 0 });
	});

	it("empties a deleted account, and does nothing the second time", async () => {
		const t = limitedBackend(WELL_UNDER_THE_LIMIT);
		const { documentId, nodeId } = await createDraft(t, "Draft");
		await addLargeRows(t, documentId, nodeId);
		const purge = () =>
			t.mutation(internal.accountPurge.purgeData, { userId: OWNER.subject });

		await repeat(purge);
		expect(await rowsLeft(t)).toBe(0);
		expect(await purge()).toEqual({ done: true, deleted: 0 });
	});

	it("removes a reviewer's large suggestions from a long history", async () => {
		const t = limitedBackend(WELL_UNDER_THE_LIMIT);
		const { documentId, nodeId } = await createDraft(t, "Draft");
		for (let index = 0; index < LARGE_ROWS + 7; index += 1) {
			await t.run(async (ctx) => {
				await ctx.db.insert("docNodes", {
					documentId,
					nodeId: `owner-${index}`,
					parentNodeId: index === 0 ? nodeId : `owner-${index - 1}`,
					patch: ALMOST_1_MIB,
					selection: null,
					origin: "device",
					createdAt: index,
				});
				await ctx.db.insert("docNodes", {
					documentId,
					nodeId: `suggestion-${index}`,
					parentNodeId: nodeId,
					patch: ALMOST_1_MIB,
					selection: null,
					origin: `review:${SUGGESTER.subject}`,
					authorUserId: SUGGESTER.subject,
					createdAt: index,
				});
				await ctx.db.patch(documentId, { currentNodeId: `owner-${index}` });
			});
		}
		await repeat(() =>
			t.mutation(internal.accountPurge.purgeData, {
				userId: SUGGESTER.subject,
			}),
		);
		const authored = await t.run((ctx) =>
			ctx.db
				.query("docNodes")
				.withIndex("by_author_document", (q) =>
					q.eq("authorUserId", SUGGESTER.subject),
				)
				.first(),
		);
		expect(authored).toBeNull();
	});
});

describe("a deletion that stopped", () => {
	it("starts again an hour later", async () => {
		vi.useFakeTimers();
		vi.stubEnv("CLERK_SECRET_KEY", "test");
		vi.stubGlobal(
			"fetch",
			async () => new Response(JSON.stringify({ external_accounts: [] })),
		);
		const t = limitedBackend();
		const removed = await createDraft(t, "Draft");
		await createDraft(t, "Theirs", STRANGER);
		await t.run(async (ctx) => {
			const longAgo = Date.now() - 2 * HOUR_MS;
			await ctx.db.delete(removed.documentId);
			await ctx.db.insert("aiDocumentDeletions", {
				documentId: removed.documentId,
				userId: OWNER.subject,
				createdAt: longAgo,
				updatedAt: longAgo,
			});
			await ctx.db.insert("accountDeletions", {
				userId: STRANGER.subject,
				startedAt: longAgo,
				updatedAt: longAgo,
				phase: "rows",
			});
			await ctx.db.insert("legacyUploadCutovers", {
				name: "signed-storage-upload-v1",
				safeAfter: 0,
			});
			for (const name of [
				"scanDocumentRefs",
				"scanNodeRefs",
				"backfillBlobOwners",
			]) {
				await ctx.db.insert("migrationProgress", {
					name,
					cursor: 0,
					done: true,
					updatedAt: 0,
				});
			}
		});

		await t.mutation(internal.documentCleanup.resumeStalled, {});
		await t.mutation(internal.account.resumeStalled, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		expect(await rowsLeft(t)).toBe(0);
		expect(
			await t.run((ctx) => ctx.db.query("accountDeletions").first()),
		).toMatchObject({ phase: "purged" });
	});
});

describe("a reviewer of an account that is being deleted", () => {
	it("loses the shared draft before any row is deleted", async () => {
		const t = limitedBackend();
		const { documentId } = await createDraft(t, "Draft");
		const owner = t.withIdentity(OWNER);
		const reviewer = t.withIdentity(COMMENTER);
		await owner.mutation(api.review.addShare, {
			documentId,
			email: COMMENTER.email,
			role: "commenter",
		});
		const reads = async () => [
			await reviewer.query(api.review.getReviewerDocument, { documentId }),
			await reviewer.query(api.review.listComments, { documentId }),
			await reviewer.query(api.review.documentShareState, { documentId }),
			(await reviewer.query(api.review.listSharedWithMe, {}))[0] ?? null,
		];
		expect(await reads()).not.toContain(null);

		await t.mutation(internal.account.beginDeletion, {
			userId: OWNER.subject,
		});
		expect(await reads()).toEqual([null, null, null, null]);

		await t.mutation(internal.accountPurge.endReviewerAccess, {
			userId: OWNER.subject,
		});
		expect(
			await t.run((ctx) => ctx.db.query("documentShares").first()),
		).toBeNull();
	});
});
