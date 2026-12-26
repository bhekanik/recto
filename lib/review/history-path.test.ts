import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { materialize } from "@/convex/history";
import schema from "@/convex/schema";
import { computePatch, encodePatch } from "@/lib/history/patch";
import { mergeBranch, textEdits } from "@/lib/review/merge";
import {
	decodeWritingState,
	mapWritingState,
	materializeWriting,
} from "@/lib/writing/state";

const modules: Record<string, () => Promise<unknown>> = {
	"../../convex/documents.ts": () => import("@/convex/documents"),
	"../../convex/review.ts": () => import("@/convex/review"),
	"../../convex/_generated/api.js": () => import("@/convex/_generated/api"),
};
const OWNER = { subject: "owner-user", email: "owner@example.com" };
const REVIEWER = { subject: "reviewer-user", email: "reviewer@example.com" };
const REVIEW_ORIGIN = `review:${REVIEWER.subject}`;
const BASE = "One two.\n\nThree four.\n\nFive six.\n\nSeven eight.\n";

type Row = Doc<"docNodes">;

const isReview = (row: Row) =>
	row.origin.startsWith("review:") || row.origin.startsWith("ai:review:");

/** The answers as they were computed from every node of the document. */
const wholeHistory = {
	fork(head: string, rows: Row[]): string | null {
		const byId = new Map(rows.map((row) => [row.nodeId, row]));
		let node = byId.get(head);
		while (node && node.parentNodeId !== null) {
			const parent = byId.get(node.parentNodeId);
			if (parent && !isReview(parent)) return parent.nodeId;
			node = parent;
		}
		return node?.nodeId ?? null;
	},
	merge(doc: Doc<"documents">, head: string, rows: Row[]) {
		const fork = wholeHistory.fork(head, rows);
		if (fork === null) return null;
		try {
			const atHead = materialize(doc.currentNodeId, rows);
			const base = materialize(fork, rows);
			const suggested = materialize(head, rows);
			const current =
				doc.markdownHeadNodeId === doc.currentNodeId ? doc.markdown : atHead;
			return { atHead, current, ...mergeBranch(base, current, suggested) };
		} catch {
			return null;
		}
	},
	writing(parentId: string, rows: Row[], before: string, after: string) {
		const byId = new Map(rows.map((row) => [row.nodeId, row]));
		let explicit = byId.get(parentId);
		while (explicit && !explicit.writing) {
			explicit = byId.get(explicit.parentNodeId ?? "");
		}
		if (!explicit?.writing || !decodeWritingState(explicit.writing)) return;
		let state = materializeWriting(parentId, byId);
		if (state.alternatives.length === 0 && state.ghosts.length === 0) return;
		let markdown = before;
		for (const edit of textEdits(before, after).reverse()) {
			markdown =
				markdown.slice(0, edit.from) + edit.insert + markdown.slice(edit.to);
			state = mapWritingState(state, edit, markdown);
		}
		return JSON.stringify(state);
	},
	suggestions(
		doc: Doc<"documents">,
		branch: Doc<"reviewBranches">,
		rows: Row[],
		owned: string,
		share: Doc<"documentShares">,
	) {
		const head = branch.headNodeId;
		const fork = wholeHistory.fork(head, rows);
		if (fork === null) return null;
		const isOffHead = rows.some((row) => row.nodeId === fork && row.offHead);
		const shown =
			fork === doc.currentNodeId ||
			fork === share.headNodeId ||
			fork === branch.shownNodeId ||
			rows.some(
				(row) =>
					(row.nodeId === fork || row.parentNodeId === fork) &&
					row._creationTime >= share._creationTime &&
					!row.offHead &&
					!isReview(row) &&
					!(isOffHead && row.origin === "review-accept"),
			);
		if (!shown) return null;
		try {
			const suggested = materialize(head, rows);
			const unchanged = {
				markdown: suggested,
				headNodeId: head,
				baseNodeId: head,
				baseMarkdown: suggested,
			};
			if (fork === doc.currentNodeId) return unchanged;
			const merge = mergeBranch(materialize(fork, rows), owned, suggested, 250);
			if (merge.conflicts.length > 0) return unchanged;
			return {
				markdown: merge.markdown,
				headNodeId: head,
				baseNodeId: doc.currentNodeId,
				baseMarkdown: owned,
			};
		} catch {
			return null;
		}
	},
};

function randomFrom(seed: number) {
	let state = seed * 2_654_435_761 + 1;
	const next = () => {
		state = Math.imul(state ^ (state >>> 15), state | 1);
		state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
		return ((state ^ (state >>> 14)) >>> 0) / 4_294_967_296;
	};
	const chance = (odds: number) => next() < odds;
	const pick = <T>(items: readonly T[]): T => {
		const item = items[Math.floor(next() * items.length)];
		if (item === undefined) throw new Error("nothing to pick from");
		return item;
	};
	const edit = (text: string) => {
		const words = [...text.matchAll(/\w+/g)];
		if (words.length === 0 || chance(0.2)) {
			return `${text}Added ${Math.floor(next() * 1000)}.\n`;
		}
		const word = pick(words);
		const to = word.index + word[0].length;
		const insert = pick(["", "new", `${word[0]} more`, "x\n\ny"]);
		return text.slice(0, word.index) + insert + text.slice(to);
	};
	return { chance, pick, edit };
}

const ghostIn = (text: string) =>
	JSON.stringify({
		version: 1,
		alternatives: [],
		ghosts: [{ id: "g", location: 0, length: Math.min(6, text.length) }],
	});

async function sharedDocument() {
	const t = convexTest(schema, modules);
	const owner = t.withIdentity(OWNER);
	const reviewer = t.withIdentity(REVIEWER);
	const { documentId, rootNodeId } = await owner.mutation(
		api.documents.create,
		{},
	);
	const share = () =>
		owner.mutation(api.review.addShare, {
			documentId,
			email: REVIEWER.email,
			role: "suggester",
		});
	const rows = () =>
		t.run((ctx) =>
			ctx.db
				.query("docNodes")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
		);
	const document = async () => {
		const doc = await t.run((ctx) => ctx.db.get(documentId));
		if (!doc) throw new Error("document missing");
		return doc;
	};
	/** Reads and accepts as the app does; every answer must be the old one. */
	const expectWholeHistoryAnswers = async (branchId: Id<"reviewBranches">) => {
		const { branch, shared } = await t.run(async (ctx) => ({
			branch: await ctx.db.get(branchId),
			shared: await ctx.db.query("documentShares").first(),
		}));
		if (!branch || !shared) throw new Error("no branch or share");
		const doc = await document();
		const all = await rows();
		const head = branch.headNodeId;
		let owned = doc.markdown;
		try {
			owned = materialize(doc.currentNodeId, all);
		} catch {}
		const seen = await reviewer.query(api.review.getReviewerDocument, {
			documentId,
		});
		expect(seen).toMatchObject({
			markdown: owned,
			baseNodeId: doc.currentNodeId,
		});
		const suggestions = wholeHistory.suggestions(
			doc,
			branch,
			all,
			owned,
			shared,
		);
		expect(seen?.suggestions).toEqual(suggestions);

		const merge = wholeHistory.merge(doc, head, all);
		const args = { documentId, branchId };
		const diff = await owner.query(api.review.getBranchDiff, args);
		expect(diff).toMatchObject({
			mergeable: merge !== null,
			currentMarkdown: merge?.current ?? doc.markdown,
			branchMarkdown: merge?.markdown ?? doc.markdown,
			hasConflicts: (merge?.conflicts.length ?? 0) > 0,
		});
		if (!merge) return { outcome: "missing", suggestions } as const;
		if (merge.conflicts.length > 0) {
			return { outcome: "conflict", suggestions } as const;
		}

		const { newNodeId } = await owner.mutation(api.review.acceptBranch, args);
		expect((await document()).markdown).toBe(
			newNodeId ? merge.markdown : doc.markdown,
		);
		const known = new Set(all.map((row) => row.nodeId));
		const added = (await rows()).filter((row) => !known.has(row.nodeId));
		const before = [...all];
		let text = merge.atHead;
		let parentNodeId = doc.currentNodeId;
		for (const node of added) {
			const after = node.snapshot ?? "";
			expect(node.parentNodeId).toBe(parentNodeId);
			expect(node.writing).toBe(
				wholeHistory.writing(parentNodeId, before, text, after),
			);
			before.push(node);
			text = after;
			parentNodeId = node.nodeId;
		}
		const carried = added.some((node) => node.writing);
		return { outcome: carried ? "carried" : "merged", suggestions } as const;
	};
	return {
		t,
		owner,
		reviewer,
		documentId,
		rootNodeId,
		share,
		rows,
		document,
		expectWholeHistoryAnswers,
	};
}

/** Any tree a document can hold, and trees that lost rows, written directly. */
async function randomTree(seed: number) {
	const { chance, pick, edit } = randomFrom(seed);
	const s = await sharedDocument();
	const texts = new Map([[s.rootNodeId, ""]]);
	const ownerIds = [s.rootNodeId];
	const reviewIds: string[] = [];
	const size = pick([6, 20, 70]);
	const sharedAt = Math.floor(size * pick([0, 0.5, 0.9]));
	const writes = chance(0.6);
	for (let index = 0; index < size; index++) {
		if (index === sharedAt) await s.share();
		const byReviewer = index > 1 && chance(0.4);
		const own = byReviewer && reviewIds.length > 0 ? reviewIds : ownerIds;
		const parentNodeId = chance(0.75)
			? (own.at(-1) ?? s.rootNodeId)
			: pick(chance(0.2) ? [...ownerIds, ...reviewIds] : ownerIds);
		const before = texts.get(parentNodeId) ?? "";
		const after = before === "" ? BASE : edit(before);
		const nodeId = `n${index}`;
		const writing = writes && chance(0.1);
		await s.t.run((ctx) =>
			ctx.db.insert("docNodes", {
				documentId: s.documentId,
				nodeId,
				parentNodeId,
				patch: encodePatch(computePatch(before, after)),
				selection: null,
				origin: byReviewer
					? pick([REVIEW_ORIGIN, REVIEW_ORIGIN, "ai:review:model"])
					: "device",
				authorUserId: byReviewer && chance(0.8) ? REVIEWER.subject : undefined,
				snapshot: chance(0.1) ? after : undefined,
				writing: writing
					? pick([ghostIn(after), ghostIn(after), "", "not a state"])
					: undefined,
				createdAt: index,
				offHead: !byReviewer && (seed + index) % 3 === 0 ? true : undefined,
			}),
		);
		texts.set(nodeId, after);
		(byReviewer ? reviewIds : ownerIds).push(nodeId);
	}
	const currentNodeId = chance(0.6) ? ownerIds.at(-1) : pick(ownerIds);
	const headNodeId = reviewIds.at(-1) ?? s.rootNodeId;
	const branchId = await s.t.run(async (ctx) => {
		const atHead = texts.get(currentNodeId ?? "") ?? "";
		const isDraftAhead = chance(0.4);
		await ctx.db.patch(s.documentId, {
			currentNodeId,
			markdown: isDraftAhead ? edit(atHead) : atHead,
			markdownHeadNodeId: isDraftAhead ? currentNodeId : undefined,
		});
		if (chance(0.3)) {
			const lost = pick([...texts.keys()]);
			for (const row of await ctx.db.query("docNodes").collect()) {
				if (row.nodeId === lost) await ctx.db.delete(row._id);
			}
		}
		return await ctx.db.insert("reviewBranches", {
			documentId: s.documentId,
			reviewerUserId: REVIEWER.subject,
			baseNodeId: s.rootNodeId,
			headNodeId,
			status: "open",
			createdAt: 1,
			updatedAt: 1,
		});
	});
	return { ...s, branchId };
}

/** Sessions of both people through the API, so branches store their own fork. */
async function randomSessions(seed: number) {
	const { chance, pick, edit } = randomFrom(seed);
	const s = await sharedDocument();
	const ownerIds = [s.rootNodeId];
	const write = async (undoFirst: boolean) => {
		if (undoFirst) {
			const target = pick(ownerIds);
			await s.owner.mutation(api.documents.updateCurrentNodeId, {
				documentId: s.documentId,
				currentNodeId: target,
				markdown: materialize(target, await s.rows()),
				wordCount: 1,
				updatedAt: Date.now() + 1,
				expectedPointerRevision: (await s.document()).pointerRevision ?? 0,
			});
		}
		const { currentNodeId } = await s.document();
		const before = materialize(currentNodeId, await s.rows());
		const after = before === "" ? BASE : edit(before);
		const nodeId = crypto.randomUUID();
		const result = await s.owner.mutation(api.documents.commitEdit, {
			documentId: s.documentId,
			node: {
				nodeId,
				parentNodeId: currentNodeId,
				patch: encodePatch(computePatch(before, after)),
				selection: null,
				origin: "device",
				createdAt: 1,
				writing: chance(0.15) ? ghostIn(after) : undefined,
			},
			markdown: after,
			wordCount: 1,
			expectedHeadNodeId: currentNodeId,
			clientMutationId: nodeId,
		});
		expect(result.committed).toBe(true);
		ownerIds.push(nodeId);
	};
	await write(false);
	await s.share();
	let saved: { nodeId: string; markdown: string } | null = null;
	let branchId: Id<"reviewBranches"> | undefined;
	for (let step = 0; step < 24; step++) {
		if (chance(0.35)) {
			await write(chance(0.3));
			continue;
		}
		if (branchId && chance(0.12)) {
			const args = { documentId: s.documentId, branchId };
			const { hasConflicts } = await s.owner.query(
				api.review.getBranchDiff,
				args,
			);
			await s.owner.mutation(
				chance(0.5) && !hasConflicts
					? api.review.acceptBranch
					: api.review.rejectBranch,
				args,
			);
			branchId = undefined;
			ownerIds.push((await s.document()).currentNodeId);
			continue;
		}
		if (!saved || chance(0.2)) {
			const seen = await s.reviewer.query(api.review.getReviewerDocument, {
				documentId: s.documentId,
			});
			if (!seen) throw new Error("no access");
			saved = {
				nodeId: seen.suggestions?.baseNodeId ?? seen.baseNodeId,
				markdown: seen.suggestions?.baseMarkdown ?? seen.markdown,
			};
		}
		const markdown = edit(saved.markdown);
		const nodeId = crypto.randomUUID();
		const answer = await s.reviewer.mutation(api.review.reviewerAppend, {
			documentId: s.documentId,
			nodeId,
			parentNodeId: saved.nodeId,
			patch: encodePatch(computePatch(saved.markdown, markdown)),
			selection: null,
			createdAt: 2,
		});
		branchId = answer.branchId;
		saved = { nodeId, markdown };
	}
	return { ...s, branchId };
}

describe("review reads only the part of the history it needs", () => {
	it("gives the answers the whole history gave, for any tree", async () => {
		const seen: Record<string, number> = {};
		for (let seed = 1; seed <= 250; seed++) {
			const tree = await randomTree(seed);
			const { outcome, suggestions } = await tree
				.expectWholeHistoryAnswers(tree.branchId)
				.catch((error) => {
					throw new Error(`seed ${seed}`, { cause: error });
				});
			seen[outcome] = (seen[outcome] ?? 0) + 1;
			const kind = suggestions ? "continued" : "startedAgain";
			seen[kind] = (seen[kind] ?? 0) + 1;
		}
		for (const kind of [
			"missing",
			"conflict",
			"carried",
			"merged",
			"continued",
			"startedAgain",
		]) {
			expect(seen[kind], kind).toBeGreaterThan(8);
		}
	});

	it("finds the fork of a branch that was built by its own appends", async () => {
		let checked = 0;
		for (let seed = 1; seed <= 60; seed++) {
			const s = await randomSessions(seed);
			if (!s.branchId) continue;
			const { branchId } = s;
			const branch = await s.t.run((ctx) => ctx.db.get(branchId));
			expect(branch?.forkNodeId, `seed ${seed}`).toBe(
				wholeHistory.fork(branch?.headNodeId ?? "", await s.rows()),
			);
			await s.expectWholeHistoryAnswers(branchId).catch((error) => {
				throw new Error(`seed ${seed}`, { cause: error });
			});
			checked++;
		}
		expect(checked).toBeGreaterThan(30);
	});
});
