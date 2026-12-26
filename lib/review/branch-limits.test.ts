import { ConvexError, getDocumentSize } from "convex/values";
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import schema from "@/convex/schema";
import { computePatch, encodePatch } from "@/lib/history/patch";
import { classifyRefusal } from "@/lib/sync/refusal";

const modules: Record<string, () => Promise<unknown>> = {
	"../../convex/documents.ts": () => import("@/convex/documents"),
	"../../convex/review.ts": () => import("@/convex/review"),
	"../../convex/_generated/api.js": () => import("@/convex/_generated/api"),
};
const OWNER = { subject: "owner-user", email: "owner@example.com" };
const REVIEWER = { subject: "reviewer-user", email: "reviewer@example.com" };
const OTHER = { subject: "other-user", email: "other@example.com" };
const MEBIBYTE = 1024 * 1024;

async function setup(text = "One.\n") {
	const t = convexTest({ schema, modules, transactionLimits: true });
	const owner = t.withIdentity(OWNER);
	const { documentId, rootNodeId } = await owner.mutation(
		api.documents.create,
		{},
	);
	for (const { email } of [REVIEWER, OTHER]) {
		await owner.mutation(api.review.addShare, {
			documentId,
			email,
			role: "suggester",
		});
	}
	const chain = async (args: {
		from: string;
		prefix: string;
		count: number;
		snapshotEvery: number;
		reviewer?: string;
	}) => {
		let parentNodeId = args.from;
		for (let start = 0; start < args.count; start += 50) {
			await t.run(async (ctx) => {
				for (let i = start; i < Math.min(start + 50, args.count); i++) {
					const nodeId = `${args.prefix}${i}`;
					await ctx.db.insert("docNodes", {
						documentId,
						nodeId,
						parentNodeId,
						patch: encodePatch({ from: 0, to: 0, insert: "" }),
						snapshot: i % args.snapshotEvery === 0 ? text : undefined,
						selection: null,
						origin: args.reviewer ? `review:${args.reviewer}` : "device",
						authorUserId: args.reviewer,
						createdAt: i,
					});
					parentNodeId = nodeId;
				}
			});
		}
		return parentNodeId;
	};
	const setHead = (currentNodeId: string) =>
		t.run((ctx) =>
			ctx.db.patch(documentId, {
				currentNodeId,
				markdown: text,
				markdownHeadNodeId: currentNodeId,
			}),
		);
	const node = (parentNodeId: string, after = `${text}Two.\n`) => ({
		documentId,
		nodeId: crypto.randomUUID(),
		parentNodeId,
		patch: encodePatch(computePatch(text, after)),
		selection: null,
		createdAt: 1,
	});
	const send = (who: typeof OWNER, args: ReturnType<typeof node>) =>
		t.withIdentity(who).mutation(api.review.reviewerAppend, args);
	const row = (branchId: Id<"reviewBranches">) =>
		t.run((ctx) => ctx.db.get(branchId));
	return { t, owner, documentId, rootNodeId, chain, setHead, node, send, row };
}

const refusal = (attempt: Promise<unknown>) =>
	attempt.then(
		() => null,
		(error) => {
			const data = error instanceof ConvexError ? error.data : null;
			return classifyRefusal(
				new ConvexError(typeof data === "string" ? JSON.parse(data) : data),
			);
		},
	);

describe("what one open branch can hold", () => {
	it.each([
		["edits", { nodeCount: 6_000 }],
		["bytes", { byteCount: 8 * MEBIBYTE }],
	])("refuses more once it holds the most %s, until the owner closes it", async (_, full) => {
		const s = await setup();
		const head = await s.chain({
			from: s.rootNodeId,
			prefix: "o",
			count: 1,
			snapshotEvery: 1,
		});
		await s.setHead(head);
		const first = s.node(head);
		const { branchId } = await s.send(REVIEWER, first);
		await s.t.run((ctx) => ctx.db.patch(branchId, full));
		const before = await s.row(branchId);

		const next = s.node(first.nodeId);
		for (const args of [next, { ...next, branchId: undefined }]) {
			const refused = await refusal(s.send(REVIEWER, args));
			expect(refused).toMatchObject({ code: "review_full", terminal: false });
			expect(refused?.message).toContain("accept or reject");
		}
		expect(await s.row(branchId)).toEqual(before);
		await s.send(OTHER, s.node(head));

		await s.owner.mutation(api.review.rejectBranch, {
			documentId: s.documentId,
			branchId,
		});
		const { branchId: reopened } = await s.send(REVIEWER, next);
		expect(reopened).not.toBe(branchId);
		expect(await s.row(reopened)).toMatchObject({
			nodeCount: 1,
			forkNodeId: head,
		});
	});

	it("counts what a branch from before the totals already holds", async () => {
		const s = await setup();
		const head = await s.chain({
			from: s.rootNodeId,
			prefix: "o",
			count: 1,
			snapshotEvery: 1,
		});
		await s.setHead(head);
		let parentNodeId = head;
		let branchId: Id<"reviewBranches"> | undefined;
		for (let i = 0; i < 3; i++) {
			const args = s.node(parentNodeId);
			({ branchId } = await s.send(REVIEWER, args));
			parentNodeId = args.nodeId;
		}
		if (!branchId) throw new Error("no branch");
		const id = branchId;
		await s.t.run((ctx) =>
			ctx.db.patch(id, {
				nodeCount: undefined,
				byteCount: undefined,
				forkNodeId: undefined,
			}),
		);
		await s.send(REVIEWER, s.node(parentNodeId));
		const rows = await s.t.run((ctx) => ctx.db.query("docNodes").collect());
		const bytes = rows
			.filter((row) => row.branchId === id)
			.reduce((sum, row) => sum + getDocumentSize(row), 0);
		const after = await s.row(id);
		expect(after).toMatchObject({ nodeCount: 4, forkNodeId: head });
		expect(after?.byteCount).toBeGreaterThan(bytes - 200);
		expect(after?.byteCount).toBeLessThanOrEqual(bytes);
	});
});

describe("a history larger than one function may read", () => {
	const chapter = "The harbour was quiet. ".repeat(4_500);

	it("can still be suggested on, reopened, compared and accepted", async () => {
		const s = await setup(chapter);
		const head = await s.chain({
			from: s.rootNodeId,
			prefix: "o",
			count: 180,
			snapshotEvery: 1,
		});
		await s.setHead(head);
		const args = s.node(head);
		const { branchId } = await s.send(REVIEWER, args);
		const review = { documentId: s.documentId, branchId };
		const seen = await s.t
			.withIdentity(REVIEWER)
			.query(api.review.getReviewerDocument, { documentId: s.documentId });
		expect(seen?.suggestions?.markdown).toBe(`${chapter}Two.\n`);
		expect(await s.owner.query(api.review.getBranchDiff, review)).toMatchObject(
			{ mergeable: true, isTooLong: false },
		);
		const branches = await s.owner.query(api.review.listOpenBranches, {
			documentId: s.documentId,
		});
		expect(branches.map((branch) => branch.nodeCount)).toEqual([1]);
		const { markdown } = await s.owner.mutation(
			api.review.acceptBranch,
			review,
		);
		expect(markdown).toBe(`${chapter}Two.\n`);
	});

	it("refuses in words when the branch itself is longer than that", async () => {
		const s = await setup(chapter);
		const head = await s.chain({
			from: s.rootNodeId,
			prefix: "o",
			count: 1,
			snapshotEvery: 1,
		});
		await s.setHead(head);
		const tip = await s.chain({
			from: head,
			prefix: "r",
			count: 120,
			snapshotEvery: 1,
			reviewer: REVIEWER.subject,
		});
		const branchId = await s.t.run((ctx) =>
			ctx.db.insert("reviewBranches", {
				documentId: s.documentId,
				reviewerUserId: REVIEWER.subject,
				baseNodeId: head,
				headNodeId: tip,
				status: "open",
				createdAt: 1,
				updatedAt: 1,
			}),
		);
		const review = { documentId: s.documentId, branchId };
		expect(await s.owner.query(api.review.getBranchDiff, review)).toMatchObject(
			{ mergeable: false, isTooLong: true, branchMarkdown: chapter },
		);
		expect(
			await refusal(s.owner.mutation(api.review.acceptBranch, review)),
		).toMatchObject({ code: "review_history_too_long" });
		expect(
			await refusal(
				s.t.withIdentity(REVIEWER).query(api.review.getReviewerDocument, {
					documentId: s.documentId,
				}),
			),
		).toMatchObject({ code: "review_history_too_long" });
		expect(await refusal(s.send(REVIEWER, s.node(tip)))).toMatchObject({
			code: "review_full",
		});
		expect(await s.row(branchId)).toMatchObject({ headNodeId: tip });
	});
});
