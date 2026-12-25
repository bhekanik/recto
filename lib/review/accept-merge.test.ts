import { getDocumentSize } from "convex/values";
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "@/convex/_generated/api";
import schema from "@/convex/schema";
import { applyAcceptedHunks, diffRuns, groupHunks } from "@/lib/history/diff";
import { indexNodes } from "@/lib/history/materialize";
import { computePatch, encodePatch } from "@/lib/history/patch";
import { materializeWriting } from "@/lib/writing/state";

const modules: Record<string, () => Promise<unknown>> = {
	"../../convex/documents.ts": () => import("@/convex/documents"),
	"../../convex/docNodes.ts": () => import("@/convex/docNodes"),
	"../../convex/review.ts": () => import("@/convex/review"),
	"../../convex/_generated/api.js": () => import("@/convex/_generated/api"),
};

const OWNER = { subject: "owner-user", email: "owner@example.com" };
const REVIEWER = {
	subject: "reviewer-user",
	email: "reviewer@example.com",
	emailVerified: true,
};
const BASE = "One.\n\nTwo.\n\nThree.\n";

async function sharedDraft(base = BASE, writing?: string) {
	const t = convexTest(schema, modules);
	const owner = t.withIdentity(OWNER);
	const reviewer = t.withIdentity(REVIEWER);
	const { documentId, rootNodeId } = await owner.mutation(
		api.documents.create,
		{ title: "Draft" },
	);
	const write = async (
		parentNodeId: string,
		nodeId: string,
		before: string,
		after: string,
		state?: string,
	) => {
		const result = await owner.mutation(api.documents.commitEdit, {
			documentId,
			node: {
				nodeId,
				parentNodeId,
				patch: encodePatch(computePatch(before, after)),
				selection: null,
				origin: "device",
				createdAt: 1,
				writing: state,
			},
			markdown: after,
			wordCount: 1,
			expectedHeadNodeId: parentNodeId,
			clientMutationId: nodeId,
		});
		if (!result.committed) throw new Error("owner edit did not land");
	};
	await write(rootNodeId, "o1", "", base, writing);
	await owner.mutation(api.review.addShare, {
		documentId,
		email: REVIEWER.email,
		role: "suggester",
	});
	const suggest = async (
		parentNodeId: string,
		nodeId: string,
		before: string,
		after: string,
	) => {
		const { branchId } = await reviewer.mutation(api.review.reviewerAppend, {
			documentId,
			nodeId,
			parentNodeId,
			patch: encodePatch(computePatch(before, after)),
			selection: null,
			createdAt: 2,
		});
		return { documentId, branchId };
	};
	const document = async () => {
		const doc = await owner.query(api.documents.get, { documentId });
		if (!doc) throw new Error("document missing");
		return doc;
	};
	const autosave = async (markdown: string) => {
		const doc = await document();
		await owner.mutation(api.documents.updateMarkdown, {
			documentId,
			markdown,
			wordCount: 1,
			expectedUpdatedAt: doc.updatedAt,
			expectedHeadNodeId: doc.currentNodeId,
		});
	};
	const nodes = () => owner.query(api.docNodes.listSince, { documentId });
	return { t, owner, write, suggest, document, autosave, nodes };
}

describe("accepting a branch merges it into what the owner has now", () => {
	it("writes the previewed text, with the owner's saved and still-unsaved writing in it", async () => {
		const s = await sharedDraft();
		const branch = await s.suggest(
			"o1",
			"r1",
			BASE,
			BASE.replace("One.", "One (suggestion)."),
		);
		const saved = `${BASE}\nFour, by the owner.\n`;
		await s.write("o1", "o2", BASE, saved);
		const draft = `${saved}\nFive, not in a node yet.\n`;
		await s.autosave(draft);

		const diff = await s.owner.query(api.review.getBranchDiff, branch);
		const accepted = await s.owner.mutation(api.review.acceptBranch, {
			...branch,
			reviewed: diff.reviewed,
		});

		expect(diff.currentMarkdown).toBe(draft);
		expect(diff.branchMarkdown).toBe(
			draft.replace("One.", "One (suggestion)."),
		);
		expect(accepted.markdown).toBe(diff.branchMarkdown);
		expect((await s.document()).markdown).toBe(diff.branchMarkdown);
	});

	it("merges from the text the reviewer opened, not the head when their first suggestion arrived", async () => {
		const s = await sharedDraft();
		const later = `${BASE}\nWritten before the first suggestion arrived.\n`;
		await s.write("o1", "o2", BASE, later);
		const branch = await s.suggest(
			"o1",
			"r1",
			BASE,
			BASE.replace("Two.", "Two (suggestion)."),
		);
		const { markdown } = await s.owner.mutation(
			api.review.acceptBranch,
			branch,
		);
		expect(markdown).toBe(later.replace("Two.", "Two (suggestion)."));
	});

	it("previews a conflicting rewrite too large to compare word by word", async () => {
		const words = (word: string) =>
			Array.from({ length: 3000 }, (_, i) => `${word}${i}`).join(" ");
		const s = await sharedDraft(words("a"));
		const branch = await s.suggest("o1", "r1", words("a"), words("b"));
		await s.write("o1", "o2", words("a"), `${words("a")} mine`);
		expect(
			(await s.owner.query(api.review.getBranchDiff, branch)).conflictHunks,
		).toEqual({ word: null, line: [0] });
	});

	it("closes the branch without a new version when the owner already made the change", async () => {
		const s = await sharedDraft();
		const fixed = BASE.replace("Two.", "Second.");
		const branch = await s.suggest("o1", "r1", BASE, fixed);
		await s.write("o1", "o2", BASE, fixed);
		expect(
			await s.owner.mutation(api.review.acceptBranch, branch),
		).toMatchObject({ newNodeId: null, markdown: fixed });
		expect((await s.document()).currentNodeId).toBe("o2");
	});

	it("keeps ghosts and alternatives that sit between two accepted changes", async () => {
		const at = BASE.indexOf("Two.");
		const s = await sharedDraft(
			BASE,
			JSON.stringify({
				version: 1,
				alternatives: [
					{
						id: "group",
						scope: "word",
						location: at,
						length: 3,
						candidates: [{ id: "a", text: "Two", author: "human" }],
						activeId: "a",
						detached: false,
					},
				],
				ghosts: [{ id: "ghost", location: at + 3, length: 1 }],
			}),
		);
		const suggested = "First.\n\nTwo.\n\nThird.\n";
		const branch = await s.suggest("o1", "r1", BASE, suggested);
		await s.owner.mutation(api.review.acceptBranch, branch);

		const state = materializeWriting(
			(await s.document()).currentNodeId,
			indexNodes(await s.nodes()),
		);
		const moved = suggested.indexOf("Two.");
		expect(state.alternatives).toMatchObject([
			{ location: moved, length: 3, detached: false },
		]);
		expect(state.ghosts).toMatchObject([{ location: moved + 3, length: 1 }]);
	});

	it("stores an accept on a draft whose text and patch would not fit one row together", async () => {
		const base = `${"word ".repeat(120_000)}\n`;
		const s = await sharedDraft(base);
		const branch = await s.suggest("o1", "r1", base, `Start. ${base}End.\n`);
		await s.owner.mutation(api.review.acceptBranch, branch);
		const sizes = await s.t.run(async (ctx) =>
			(await ctx.db.query("docNodes").collect()).map(getDocumentSize),
		);
		expect(Math.max(...sizes)).toBeLessThan(1_048_576);
	});
});

describe("an accept is refused, and the draft left alone, when", () => {
	it.each([
		"the reviewer wrote more",
		"the owner committed",
		"the owner's draft autosaved",
	])("%s after the review was opened", async (change) => {
		const s = await sharedDraft();
		const benign = BASE.replace("One.", "One, thanks.");
		const branch = await s.suggest("o1", "r1", BASE, benign);
		const { reviewed } = await s.owner.query(api.review.getBranchDiff, branch);
		if (change === "the reviewer wrote more") {
			await s.suggest("r1", "r2", benign, "Never reviewed.");
		} else if (change === "the owner committed") {
			await s.write("o1", "o2", BASE, `Zero. ${BASE}`);
		} else {
			await s.autosave(`Zero. ${BASE}`);
		}
		const before = await s.document();
		await expect(
			s.owner.mutation(api.review.acceptBranch, { ...branch, reviewed }),
		).rejects.toThrow("review_changed");
		await expect(
			s.owner.mutation(api.review.acceptHunks, {
				...branch,
				reviewed,
				granularity: "word",
				acceptedHunks: [0],
			}),
		).rejects.toThrow("review_changed");
		expect(await s.document()).toEqual(before);
	});

	it("the branch was already accepted or rejected, even from a client that sends no heads", async () => {
		const s = await sharedDraft();
		const branch = await s.suggest("o1", "r1", BASE, `${BASE}Accepted.\n`);
		const all = {
			...branch,
			granularity: "word" as const,
			acceptedHunks: [0],
		};
		const refusedEverywhere = async () => {
			const before = await s.document();
			for (const call of [
				() => s.owner.mutation(api.review.acceptBranch, branch),
				() => s.owner.mutation(api.review.acceptHunks, all),
				() => s.owner.mutation(api.review.rejectBranch, branch),
			]) {
				await expect(call()).rejects.toThrow("review_closed");
			}
			expect(await s.document()).toEqual(before);
		};
		await s.owner.mutation(api.review.acceptBranch, branch);
		await refusedEverywhere();
		await s.t.run((ctx) =>
			ctx.db.patch(branch.branchId, { status: "rejected" }),
		);
		await refusedEverywhere();
	});

	it("a change conflicts with the owner's, until the owner picks the reviewer's version of it", async () => {
		const s = await sharedDraft();
		const branch = await s.suggest(
			"o1",
			"r1",
			BASE,
			"One.\n\nTwo by the reviewer.\n\nThird.\n",
		);
		const current = "Uno.\n\nTwo by me.\n\nThree.\n";
		await s.write("o1", "o2", BASE, current);

		const diff = await s.owner.query(api.review.getBranchDiff, branch);
		const runs = diffRuns(diff.currentMarkdown, diff.branchMarkdown);
		const [conflict = -1] = diff.conflictHunks.word ?? [];
		expect(diff.conflictHunks.word).toHaveLength(1);
		expect(applyAcceptedHunks(runs, [conflict])).toBe(
			current.replace("by me", "by the reviewer"),
		);

		const before = await s.document();
		const hunks = {
			...branch,
			granularity: "word" as const,
			acceptedHunks: groupHunks(runs).map((hunk) => hunk.index),
		};
		await expect(
			s.owner.mutation(api.review.acceptBranch, branch),
		).rejects.toThrow("review_conflict");
		await expect(
			s.owner.mutation(api.review.acceptHunks, hunks),
		).rejects.toThrow("review_conflict");
		expect(await s.document()).toEqual(before);

		const { markdown } = await s.owner.mutation(api.review.acceptHunks, {
			...hunks,
			acceptedHunks: [conflict],
			acceptedConflicts: [conflict],
		});
		expect(markdown).toBe(current.replace("by me", "by the reviewer"));
	});

	it.each([
		"the text the reviewer started from",
		"an ancestor of that text",
	])("%s is gone from history", async (missing) => {
		const s = await sharedDraft();
		const branch = await s.suggest("o1", "r1", BASE, `${BASE}More.\n`);
		await s.write("o1", "o2", BASE, `Zero. ${BASE}`);
		await s.t.run(async (ctx) => {
			for (const row of await ctx.db.query("docNodes").collect()) {
				const isBase = row.nodeId === "o1";
				const isRoot = row.parentNodeId === null;
				if (missing === "an ancestor of that text" ? isRoot : isBase)
					await ctx.db.delete(row._id);
				else if (!isBase)
					await ctx.db.patch(row._id, { snapshot: "a snapshot" });
			}
		});
		const before = await s.document();
		expect(await s.owner.query(api.review.getBranchDiff, branch)).toMatchObject(
			{ mergeable: false, branchMarkdown: before.markdown },
		);
		await expect(
			s.owner.mutation(api.review.acceptBranch, branch),
		).rejects.toThrow("review_history_missing");
		expect(await s.document()).toEqual(before);
	});
});
