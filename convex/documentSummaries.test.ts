import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules: Record<string, () => Promise<unknown>> = {
	"./documentCleanup.ts": () => import("./documentCleanup"),
	"./documents.ts": () => import("./documents"),
	"./docNodes.ts": () => import("./docNodes"),
	"./migrations.ts": () => import("./migrations"),
	"./overflow.ts": () => import("./overflow"),
	"./review.ts": () => import("./review"),
	"./_generated/api.js": () => import("./_generated/api"),
	"./_generated/server.js": () => import("./_generated/server"),
};
const OWNER = { subject: "owner-user", email: "owner@example.com" };
const REVIEWER = { subject: "reviewer-user", email: "reviewer@example.com" };
type Backend = TestConvex<typeof schema>;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const list = (t: Backend) =>
	t.withIdentity(OWNER).query(api.documents.list, {});

const documentRows = (t: Backend) =>
	t.run(async (ctx) =>
		(
			await ctx.db
				.query("documents")
				.withIndex("by_user_updated", (q) => q.eq("userId", OWNER.subject))
				.order("desc")
				.collect()
		).map((doc) => ({
			_id: doc._id,
			title: doc.title,
			titleMode: doc.titleMode ?? "manual",
			wordCount: doc.wordCount,
			updatedAt: doc.updatedAt,
			documentUuid: doc.documentUuid,
		})),
	);

const legacyDocument = (t: Backend, index: number) =>
	t.run((ctx) =>
		ctx.db.insert("documents", {
			userId: OWNER.subject,
			title: `Legacy ${index}`,
			markdown: "body",
			wordCount: index,
			currentNodeId: "root",
			createdAt: index,
			updatedAt: index,
		}),
	);

const resume = (t: Backend, restart?: boolean) =>
	t.mutation(internal.migrations.resumeDocumentSummaries, { restart });

const finish = (t: Backend) => t.finishAllScheduledFunctions(vi.runAllTimers);

const runNextStep = async (t: Backend) => {
	vi.advanceTimersToNextTimer();
	await t.finishInProgressScheduledFunctions();
};

const pendingSteps = (t: Backend) =>
	t.run(async (ctx) =>
		(await ctx.db.system.query("_scheduled_functions").collect()).filter(
			(job) => job.state.kind === "pending",
		),
	);

it("lists every document while the backfill runs and after it ends", async () => {
	const t = convexTest(schema, modules);
	for (let index = 0; index < 70; index += 1) await legacyDocument(t, index);

	await resume(t);
	await runNextStep(t);
	expect(
		await t.run((ctx) => ctx.db.query("documentSummaries").collect()),
	).toHaveLength(64);
	expect(await list(t)).toEqual(await documentRows(t));

	await finish(t);
	const [stale] = await t.run((ctx) => ctx.db.query("documents").take(1));
	if (!stale) throw new Error("no document");
	await t.run((ctx) => ctx.db.patch(stale._id, { title: "Unlisted" }));
	expect(await list(t)).not.toEqual(await documentRows(t));
	await resume(t);
	expect(await pendingSteps(t)).toHaveLength(0);
});

it("repairs everything an older backend changed, and lists the documents meanwhile", async () => {
	const t = convexTest(schema, modules);
	const owner = t.withIdentity(OWNER);
	const { documentId: deleted } = await owner.mutation(api.documents.create, {
		title: "Café Deleted",
	});
	const { documentId: renamed } = await owner.mutation(api.documents.create, {
		title: "Café Renamed",
	});
	for (let index = 0; index < 70; index += 1) await legacyDocument(t, index);
	await resume(t);
	await finish(t);
	await t.run(async (ctx) => {
		await ctx.db.delete(deleted);
		await ctx.db.patch(renamed, { title: "Café saved by old code" });
		for (const table of [
			"documentSummaries",
			"documentAccentedIndex",
			"documentOwners",
		] as const) {
			const row = await ctx.db
				.query(table)
				.withIndex("by_document", (q) => q.eq("documentId", renamed))
				.unique();
			if (row) await ctx.db.patch(row._id, { userId: REVIEWER.subject });
		}
		const summary = await ctx.db
			.query("documentSummaries")
			.withIndex("by_document", (q) => q.eq("documentId", renamed))
			.unique();
		if (summary) {
			await ctx.db.patch(summary._id, {
				accentedTokens: "legacy",
				accentedIndexed: undefined,
			});
		}
	});
	await legacyDocument(t, 70);

	await resume(t, true);
	for (let step = 0; (await pendingSteps(t)).length > 0; step += 1) {
		if (step > 20) throw new Error("backfill did not converge");
		expect(await list(t)).toEqual(await documentRows(t));
		await runNextStep(t);
	}

	expect(await list(t)).toEqual(await documentRows(t));
	const readHistory = (documentId: Id<"documents">, user = OWNER) =>
		t.withIdentity(user).query(api.docNodes.newestPosition, { documentId });
	expect(await readHistory(renamed)).toBeGreaterThan(0);
	await expect(readHistory(renamed, REVIEWER)).rejects.toThrow("not found");
	await expect(readHistory(deleted)).rejects.toThrow("not found");
	expect(
		await t.run(async (ctx) => [
			(await ctx.db.query("documentSummaries").collect()).length,
			(await ctx.db.query("documentOwners").collect()).length,
			(await ctx.db.query("documentAccentedIndex").collect()).map((row) => ({
				documentId: row.documentId,
				userId: row.userId,
			})),
		]),
	).toEqual([72, 72, [{ documentId: renamed, userId: OWNER.subject }]]);
	const repairedSummary = await t.run((ctx) =>
		ctx.db
			.query("documentSummaries")
			.withIndex("by_document", (q) => q.eq("documentId", renamed))
			.unique(),
	);
	expect(repairedSummary?.accentedTokens).toBeUndefined();
	expect(repairedSummary?.accentedIndexed).toBe(true);
});

it("always starts a new chain on restart, and stops the older one", async () => {
	const t = convexTest(schema, modules);
	for (let index = 0; index < 70; index += 1) await legacyDocument(t, index);
	await resume(t);
	await resume(t);
	expect(await pendingSteps(t)).toHaveLength(1);

	await runNextStep(t);
	await resume(t, true);
	await resume(t, true);
	await runNextStep(t);
	await runNextStep(t);
	await runNextStep(t);
	expect(await pendingSteps(t)).toHaveLength(1);

	await t.run(async (ctx) => {
		for (const job of await ctx.db.system
			.query("_scheduled_functions")
			.collect()) {
			if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
		}
	});
	await resume(t);
	expect(await pendingSteps(t)).toHaveLength(0);
	await resume(t, true);
	expect(await pendingSteps(t)).toHaveLength(1);
	await finish(t);
	const [stale] = await t.run((ctx) => ctx.db.query("documents").take(1));
	if (!stale) throw new Error("no document");
	await t.run((ctx) => ctx.db.patch(stale._id, { title: "Unlisted" }));
	expect(await list(t)).not.toEqual(await documentRows(t));
});

it("matches the documents after every kind of write", async () => {
	const t = convexTest(schema, modules);
	await resume(t);
	await finish(t);
	const owner = t.withIdentity(OWNER);
	const { documentId, rootNodeId } = await owner.mutation(
		api.documents.create,
		{ documentUuid: "uuid-1" },
	);
	const other = await owner.mutation(api.documents.create, { title: "Other" });
	const check = async (id: Id<"documents"> = documentId) => {
		vi.advanceTimersByTime(1_000);
		const listed = await list(t);
		expect(listed).toEqual(await documentRows(t));
		return listed.find((row) => row._id === id);
	};
	expect(await check()).toMatchObject({ documentUuid: "uuid-1" });

	const commit = (nodeId: string, parentNodeId: string, markdown: string) =>
		owner.mutation(api.documents.commitEdit, {
			documentId,
			node: {
				nodeId,
				parentNodeId,
				patch: JSON.stringify({ from: 0, to: 0, insert: markdown }),
				snapshot: markdown,
				selection: null,
				origin: "device",
				createdAt: 1,
			},
			markdown,
			wordCount: 2,
			title: "Derived",
			expectedHeadNodeId: parentNodeId,
			clientMutationId: nodeId,
		});
	await commit("n1", rootNodeId, "one two");
	expect(await check()).toMatchObject({ title: "Derived", wordCount: 2 });

	const doc = await owner.query(api.documents.get, { documentId });
	await owner.mutation(api.documents.updateMarkdown, {
		documentId,
		markdown: "one two three",
		wordCount: 3,
		expectedUpdatedAt: doc?.updatedAt ?? 0,
		expectedHeadNodeId: "n1",
	});
	expect(await check()).toMatchObject({ wordCount: 3 });

	await owner.mutation(api.documents.updateCurrentNodeId, {
		documentId,
		currentNodeId: rootNodeId,
		markdown: "",
		wordCount: 0,
		updatedAt: Date.now(),
		expectedPointerRevision: 1,
	});
	expect(await check()).toMatchObject({ wordCount: 0 });

	await owner.mutation(api.documents.rename, {
		documentId,
		title: "Named Café",
	});
	expect(await check()).toMatchObject({
		title: "Named Café",
		titleMode: "manual",
	});
	expect(
		await t.run((ctx) =>
			ctx.db
				.query("documentAccentedIndex")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.unique(),
		),
	).not.toBeNull();

	await owner.mutation(api.review.addShare, {
		documentId,
		email: REVIEWER.email,
		role: "suggester",
	});
	const { branchId } = await t
		.withIdentity(REVIEWER)
		.mutation(api.review.reviewerAppend, {
			documentId,
			nodeId: "suggested",
			parentNodeId: rootNodeId,
			patch: JSON.stringify({ from: 0, to: 0, insert: "four new words here" }),
			snapshot: "four new words here",
			selection: null,
			createdAt: 2,
		});
	await owner.mutation(api.review.acceptBranch, { documentId, branchId });
	expect(await check()).toMatchObject({ wordCount: 4 });

	await owner.mutation(api.documents.remove, { documentId });
	expect(await check()).toBeUndefined();
	expect(
		await t.run(async (ctx) =>
			(await ctx.db.query("documentOwners").collect()).map(
				(row) => row.documentId,
			),
		),
	).toEqual([other.documentId]);
	expect(
		await t.run((ctx) => ctx.db.query("documentAccentedIndex").collect()),
	).toEqual([]);
});
