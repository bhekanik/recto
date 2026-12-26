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
		const diff = await s.owner.query(api.review.getBranchDiff, branch);
		expect(diff.conflictHunks).toEqual({ word: null, line: [0] });
		const all = { ...branch, acceptedHunks: [0], acceptedConflicts: [0] };
		await expect(
			s.owner.mutation(api.review.acceptHunks, { ...all, granularity: "word" }),
		).rejects.toThrow("review_too_many_changes");
		expect(
			await s.owner.mutation(api.review.acceptHunks, {
				...all,
				granularity: "line",
			}),
		).toMatchObject({ markdown: words("b"), hunkCount: 1 });
	});

	it("offers a conflicting rewrite of too many lines as one choice, not hunks a client numbered itself", async () => {
		const lines = (word: string) =>
			Array.from({ length: 1600 }, (_, i) =>
				i % 2 ? "same\n" : `${word}${i}\n`,
			).join("");
		const s = await sharedDraft(lines("a"));
		const branch = await s.suggest("o1", "r1", lines("a"), lines("b"));
		await s.write("o1", "o2", lines("a"), `${lines("a")}mine\n`);
		const diff = await s.owner.query(api.review.getBranchDiff, branch);
		expect(diff.conflictHunks.line).toEqual([0]);
		const first = {
			...branch,
			granularity: "line" as const,
			acceptedHunks: [0],
		};
		await expect(
			s.owner.mutation(api.review.acceptHunks, first),
		).rejects.toThrow("review_conflict");
		const { markdown } = await s.owner.mutation(api.review.acceptHunks, {
			...first,
			acceptedConflicts: [0],
		});
		expect(markdown).toBe(diff.branchMarkdown);
	});

	it.each([
		{
			loses: "a word the merge keeps",
			granularity: "word" as const,
			base: "cat sat. a the cat \nthe \nX sat. ",
			current: "own0 cat sat. a own2 the own1 \nthe \nX sat. ",
			suggested: "cat the cat cat rev2 b b \nX sat. ",
		},
		{
			loses: "a word in a conflict",
			granularity: "word" as const,
			base: "A bar foo X X X Y",
			current: "A B X X X X Y",
			suggested: "A X X X Z",
		},
		{
			loses: "a line in a conflict",
			granularity: "line" as const,
			base: "Intro.\nOld1\nOld2\nSame\nSame\nEnd.\n",
			current: "Intro.\nMine\nSame\nSame\nSame\nEnd.\n",
			suggested: "Intro.\nSame\nSame\nFin.\n",
		},
		{
			loses: "the choice about a reviewer's word",
			granularity: "word" as const,
			base: "A bar foo X X X Y",
			current: "A X X X Y",
			suggested: "A B X X X X Z",
		},
	])("marks every change that would lose $loses", async (example) => {
		const { base, current, suggested, granularity } = example;
		const s = await sharedDraft(base);
		const branch = await s.suggest("o1", "r1", base, suggested);
		await s.write("o1", "o2", base, current);
		const diff = await s.owner.query(api.review.getBranchDiff, branch);
		const unmarked = groupHunks(
			diffRuns(diff.currentMarkdown, diff.branchMarkdown, granularity),
		)
			.map((hunk) => hunk.index)
			.filter((index) => !diff.conflictHunks[granularity]?.includes(index));
		const { markdown } = await s.owner.mutation(api.review.acceptHunks, {
			...branch,
			granularity,
			acceptedHunks: unmarked,
		});
		expect(markdown).toBe(current);
	});

	it("moves the draft's time forward even when the clock is behind it, so an older review stays stale", async () => {
		const s = await sharedDraft();
		const branch = await s.suggest("o1", "r1", BASE, `${BASE}More.\n`);
		const ahead = Date.now() + 60_000;
		await s.t.run((ctx) =>
			ctx.db.patch(branch.documentId, { updatedAt: ahead }),
		);
		await s.owner.mutation(api.review.acceptBranch, branch);
		expect((await s.document()).updatedAt).toBeGreaterThan(ahead);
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

	it.each([
		{
			edits: "two accepted changes",
			draft: BASE,
			suggested: "First.\n\nTwo.\n\nThird.\n",
		},
		{
			edits: "two unsaved edits",
			draft: `Zero.\n\n${BASE}\nFour.\n`,
			suggested: BASE.replace("Three.", "Three (suggestion)."),
		},
	])("keeps ghosts and alternatives that sit between $edits", async ({
		draft,
		suggested,
	}) => {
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
		const branch = await s.suggest("o1", "r1", BASE, suggested);
		if (draft !== BASE) await s.autosave(draft);
		const { markdown } = await s.owner.mutation(
			api.review.acceptBranch,
			branch,
		);

		const state = materializeWriting(
			(await s.document()).currentNodeId,
			indexNodes(await s.nodes()),
		);
		const moved = markdown.indexOf("Two.");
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

	it("keeps an image that only a saved alternative of the draft still uses", async () => {
		const image =
			"https://x.convex.cloud/api/storage/11111111-1111-4111-8111-111111111111";
		const s = await sharedDraft(
			BASE,
			JSON.stringify({
				version: 1,
				alternatives: [
					{
						id: "group",
						scope: "word",
						location: BASE.indexOf("Two."),
						length: 3,
						candidates: [
							{ id: "a", text: "Two", author: "human" },
							{ id: "b", text: `![](${image})`, author: "human" },
						],
						activeId: "a",
						detached: false,
					},
				],
				ghosts: [],
			}),
		);
		const branch = await s.suggest(
			"o1",
			"r1",
			BASE,
			BASE.replace("Three.", "Three (suggestion)."),
		);
		await s.owner.mutation(api.review.acceptBranch, branch);

		const head = (await s.document()).currentNodeId;
		const rows = await s.t.run((ctx) => ctx.db.query("docNodes").collect());
		const row = rows.find((node) => node.nodeId === head);
		expect(row?.writing).toContain(image);
		const sources = await s.t.run((ctx) =>
			ctx.db.query("blobRefSources").collect(),
		);
		expect(
			sources.find(({ sourceId }) => sourceId === row?._id)?.tokens,
		).toEqual([image.split("/").at(-1)]);
	});
});
