import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import schema from "@/convex/schema";
import { diffRuns, groupHunks } from "@/lib/history/diff";
import { computePatch, encodePatch } from "@/lib/history/patch";

const modules = {
	"../../convex/docNodes.ts": () => import("@/convex/docNodes"),
	"../../convex/documents.ts": () => import("@/convex/documents"),
	"../../convex/review.ts": () => import("@/convex/review"),
	"../../convex/_generated/api.js": () => import("@/convex/_generated/api"),
};

const OWNER = { subject: "owner-user", email: "owner@example.com" };
const REVIEWER = { subject: "reviewer-user", email: "reviewer@example.com" };
const OTHER = { subject: "other-user", email: "other@example.com" };

const TEXT =
	"The harbour was quiet that morning.\n\nNobody told the gulls.\n\nThe boats stayed in.";

const BEFORE_SHARE = "The harbour was closed.\n\nA salary figure.";

async function setup() {
	const t = convexTest(schema, modules);
	const owner = t.withIdentity(OWNER);
	const { documentId, rootNodeId } = await owner.mutation(
		api.documents.create,
		{},
	);
	let head = rootNodeId;
	let ownerMarkdown = "";
	const ownerWrites = async (markdown: string, writing?: string) => {
		const nodeId = crypto.randomUUID();
		const result = await owner.mutation(api.documents.commitEdit, {
			documentId,
			node: {
				nodeId,
				parentNodeId: head,
				patch: encodePatch(computePatch(ownerMarkdown, markdown)),
				selection: null,
				origin: "device-owner",
				createdAt: Date.now(),
				writing,
			},
			markdown,
			wordCount: 1,
			title: "Harbour",
			expectedHeadNodeId: head,
			clientMutationId: crypto.randomUUID(),
		});
		expect(result.committed).toBe(true);
		head = nodeId;
		ownerMarkdown = markdown;
	};
	const headWasLeftOn = async (nodeId: string, markdown: string) => {
		await t.run((ctx) =>
			ctx.db.patch(documentId, {
				currentNodeId: nodeId,
				markdown,
				markdownHeadNodeId: nodeId,
			}),
		);
		head = nodeId;
		ownerMarkdown = markdown;
	};
	const ownerUndoesTo = async (nodeId: string, markdown: string) => {
		const moved = await owner.mutation(api.documents.updateCurrentNodeId, {
			documentId,
			currentNodeId: nodeId,
			markdown,
			wordCount: 1,
			updatedAt: Date.now(),
			expectedPointerRevision: (await t.run((ctx) => ctx.db.get(documentId)))
				?.pointerRevision,
		});
		expect(moved.applied).toBe(true);
		head = nodeId;
		ownerMarkdown = markdown;
	};
	const strayNode = (parentNodeId: string, before: string, after: string) => ({
		nodeId: crypto.randomUUID(),
		parentNodeId,
		patch: encodePatch(computePatch(before, after)),
		selection: null,
		origin: "device-other",
		createdAt: Date.now(),
	});
	const recoversDraft = async (
		parentNodeId: string,
		before: string,
		after: string,
	) => {
		const node = strayNode(parentNodeId, before, after);
		await owner.mutation(api.docNodes.append, { documentId, ...node });
		return node.nodeId;
	};
	const savesDiverged = async (
		parentNodeId: string,
		before: string,
		after: string,
	) => {
		const node = strayNode(parentNodeId, before, after);
		const result = await owner.mutation(api.documents.commitEdit, {
			documentId,
			node,
			markdown: after,
			wordCount: 1,
			expectedHeadNodeId: parentNodeId,
			clientMutationId: crypto.randomUUID(),
		});
		expect(result.committed).toBe(false);
		return node.nodeId;
	};
	const readOwner = async () => {
		const doc = await t.run((ctx) => ctx.db.get(documentId));
		head = doc?.currentNodeId ?? head;
		ownerMarkdown = doc?.markdown ?? ownerMarkdown;
		return ownerMarkdown;
	};
	const share = (email: string, role: "suggester" | "commenter") =>
		owner.mutation(api.review.addShare, { documentId, email, role });
	const read = async (who: typeof OWNER) => {
		const seen = await t
			.withIdentity(who)
			.query(api.review.getReviewerDocument, { documentId });
		if (!seen) throw new Error("no access");
		return seen;
	};
	const open = async (who: typeof OWNER) => {
		const seen = await read(who);
		const session = seen.suggestions ?? {
			markdown: seen.markdown,
			baseNodeId: seen.baseNodeId,
			baseMarkdown: seen.markdown,
		};
		let saved = { nodeId: session.baseNodeId, markdown: session.baseMarkdown };
		let markdown = session.markdown;
		const replace = async (from: string, to: string, isAnswered = true) => {
			expect(markdown).toContain(from);
			markdown = markdown.replace(from, to);
			const nodeId = crypto.randomUUID();
			await t.withIdentity(who).mutation(api.review.reviewerAppend, {
				documentId,
				nodeId,
				parentNodeId: saved.nodeId,
				patch: encodePatch(computePatch(saved.markdown, markdown)),
				selection: null,
				createdAt: Date.now(),
			});
			if (isAnswered) saved = { nodeId, markdown };
		};
		return { markdown, replace };
	};
	const append = (who: typeof OWNER, parentNodeId: string, insert: string) =>
		t.withIdentity(who).mutation(api.review.reviewerAppend, {
			documentId,
			nodeId: crypto.randomUUID(),
			parentNodeId,
			patch: encodePatch({ from: 0, to: 0, insert }),
			selection: null,
			createdAt: Date.now(),
		});
	const assistantSuggests = (branchMarkdown: string) =>
		owner.mutation(api.review.aiSuggestBranch, { documentId, branchMarkdown });
	const ownerHead = () => head;
	const branches = () =>
		owner.query(api.review.listOpenBranches, { documentId });
	const diff = (branchId: Id<"reviewBranches">) =>
		owner.query(api.review.getBranchDiff, { documentId, branchId });
	const accept = async () => {
		const [branch] = await branches();
		if (!branch) throw new Error("No open branch");
		await owner.mutation(api.review.acceptBranch, {
			documentId,
			branchId: branch._id,
			reviewed: (await diff(branch._id)).reviewed,
		});
		return readOwner();
	};
	const savesDraft = async (markdown: string) => {
		const doc = await t.run((ctx) => ctx.db.get(documentId));
		if (!doc) throw new Error("No document");
		const saved = await owner.mutation(api.documents.updateMarkdown, {
			documentId,
			markdown,
			wordCount: 1,
			expectedUpdatedAt: doc.updatedAt,
			expectedHeadNodeId: head,
		});
		expect(saved.stale).toBe(false);
	};
	const acceptsReviewersVersion = async () => {
		const [branch] = await branches();
		if (!branch) throw new Error("No open branch");
		const seen = await diff(branch._id);
		const hunks = groupHunks(
			diffRuns(seen.currentMarkdown, seen.branchMarkdown, "line"),
		);
		await owner.mutation(api.review.acceptHunks, {
			documentId,
			branchId: branch._id,
			granularity: "line",
			acceptedHunks: hunks.map((hunk) => hunk.index),
			acceptedConflicts: seen.conflictHunks.line ?? [],
			reviewed: seen.reviewed,
		});
		return readOwner();
	};
	const parentOf = async (nodeId: string) => {
		const rows = await t.run((ctx) => ctx.db.query("docNodes").collect());
		const parent = rows.find((row) => row.nodeId === nodeId)?.parentNodeId;
		if (!parent) throw new Error("No parent");
		return parent;
	};
	const reject = async () => {
		const [branch] = await branches();
		if (!branch) throw new Error("No open branch");
		await owner.mutation(api.review.rejectBranch, {
			documentId,
			branchId: branch._id,
		});
	};
	await ownerWrites(BEFORE_SHARE);
	const nodeBeforeShare = head;
	await ownerWrites(TEXT);
	await share(REVIEWER.email, "suggester");
	return {
		ownerWrites,
		ownerUndoesTo,
		headWasLeftOn,
		recoversDraft,
		savesDiverged,
		nodeBeforeShare,
		readOwner,
		share,
		read,
		open,
		append,
		assistantSuggests,
		ownerHead,
		branches,
		diff,
		accept,
		savesDraft,
		acceptsReviewersVersion,
		parentOf,
		reject,
	};
}

describe("a reviewer who comes back", () => {
	it("continues from their own suggestions, and one accept takes both sessions", async () => {
		const s = await setup();
		await (await s.open(REVIEWER)).replace("quiet", "still");

		const second = await s.open(REVIEWER);
		expect(second.markdown).toBe(TEXT.replace("quiet", "still"));
		await second.replace("stayed in", "stayed home");

		expect(await s.branches()).toHaveLength(1);
		expect(await s.accept()).toBe(
			TEXT.replace("quiet", "still").replace("stayed in", "stayed home"),
		);
		expect((await s.read(REVIEWER)).suggestions).toBeNull();
	});

	it("sees the owner's newer text with their suggestions in it, and neither is lost on accept", async () => {
		const s = await setup();
		await (await s.open(REVIEWER)).replace("quiet", "still");
		await s.ownerWrites(TEXT.replace("Nobody", "No one"));

		const second = await s.open(REVIEWER);
		const both = TEXT.replace("quiet", "still").replace("Nobody", "No one");
		expect(second.markdown).toBe(both);
		await second.replace("stayed in", "stayed home");

		const [branch] = await s.branches();
		if (!branch) throw new Error("No open branch");
		expect(await s.diff(branch._id)).toMatchObject({
			hasConflicts: false,
			mergeable: true,
		});
		expect(await s.accept()).toBe(both.replace("stayed in", "stayed home"));
	});

	it("keeps their own version of a passage that the owner also changed, still marked as a conflict", async () => {
		const s = await setup();
		await (await s.open(REVIEWER)).replace("quiet", "still");
		await s.ownerWrites(TEXT.replace("quiet", "loud"));

		const second = await s.open(REVIEWER);
		expect(second.markdown).toBe(TEXT.replace("quiet", "still"));
		await second.replace("stayed in", "stayed home");

		const [branch] = await s.branches();
		if (!branch) throw new Error("No open branch");
		expect((await s.diff(branch._id)).hasConflicts).toBe(true);
		expect(await s.readOwner()).toContain("loud");
	});

	it("keeps writing after the owner accepts, and only the new change is suggested", async () => {
		const s = await setup();
		const session = await s.open(REVIEWER);
		await session.replace("quiet", "still");
		const accepted = await s.accept();
		await session.replace("stayed in", "stayed home");

		const [branch] = await s.branches();
		if (!branch) throw new Error("No open branch");
		const diff = await s.diff(branch._id);
		expect(diff.currentMarkdown).toBe(accepted);
		expect(diff.branchMarkdown).toBe(
			accepted.replace("stayed in", "stayed home"),
		);
		expect(diff.hasConflicts).toBe(false);
	});

	it("keeps their suggestions when the owner undoes past the version that was shared", async () => {
		const s = await setup();
		await (await s.open(REVIEWER)).replace("Nobody", "No one");
		await s.share(REVIEWER.email, "commenter");
		await s.share(REVIEWER.email, "suggester");

		await s.ownerUndoesTo(s.nodeBeforeShare, BEFORE_SHARE);
		expect((await s.open(REVIEWER)).markdown).toContain("No one");
		await s.ownerWrites(`${BEFORE_SHARE}\n\nA new start.`);
		expect((await s.open(REVIEWER)).markdown).toContain("No one");
	});

	it("keeps suggestions written on an older version the owner had gone back to", async () => {
		const s = await setup();
		const shared = s.ownerHead();
		const recovered = await s.recoversDraft(shared, TEXT, "A recovered draft.");

		for (const [nodeId, text] of [
			[s.nodeBeforeShare, BEFORE_SHARE],
			[recovered, "A recovered draft."],
		] as const) {
			await s.ownerUndoesTo(nodeId, text);
			await (await s.open(REVIEWER)).replace(text, `${text} My addition.`);
			await s.ownerUndoesTo(shared, TEXT);
			expect((await s.open(REVIEWER)).markdown).toContain("My addition.");
			await s.reject();
		}
	});

	it("keeps a first suggestion saved after the owner wrote on from a recovered draft", async () => {
		const s = await setup();
		const recovered = await s.recoversDraft(
			s.ownerHead(),
			TEXT,
			"A recovered draft.",
		);
		await s.ownerUndoesTo(recovered, "A recovered draft.");
		const visit = await s.open(REVIEWER);
		await s.ownerWrites("A recovered draft.\n\nThe owner writes on.");
		await visit.replace("recovered", "found");
		expect((await s.open(REVIEWER)).markdown).toContain("A found draft.");
	});

	it("keeps their suggestions after an older version left the draft on them and the owner went back", async () => {
		const s = await setup();
		const shared = s.ownerHead();
		await s.ownerUndoesTo(s.nodeBeforeShare, BEFORE_SHARE);
		const visit = await s.open(REVIEWER);
		await visit.replace("closed", "shut");
		const [branch] = await s.branches();
		if (!branch) throw new Error("No open branch");
		await s.headWasLeftOn(
			branch.headNodeId,
			BEFORE_SHARE.replace("closed", "shut"),
		);
		await visit.replace("shut", "shut tight");
		await s.ownerUndoesTo(shared, TEXT);
		expect((await s.open(REVIEWER)).markdown).toContain("shut tight");
	});

	it("lets everyone go on when an older version left the draft on a suggestion", async () => {
		const s = await setup();
		await s.share(OTHER.email, "suggester");
		await (await s.open(REVIEWER)).replace("quiet", "still");
		const [branch] = await s.branches();
		if (!branch) throw new Error("No open branch");
		await s.headWasLeftOn(branch.headNodeId, TEXT.replace("quiet", "still"));

		await (await s.open(OTHER)).replace("gulls", "crows");
		await s.ownerWrites(
			TEXT.replace("quiet", "still").replace("boats", "ships"),
		);
		expect((await s.open(OTHER)).markdown).toBe(
			TEXT.replace("quiet", "still")
				.replace("gulls", "crows")
				.replace("boats", "ships"),
		);
		const other = (await s.branches()).find(
			({ reviewerUserId }) => reviewerUserId === OTHER.subject,
		);
		if (!other) throw new Error("No open branch");
		expect((await s.diff(other._id)).hasConflicts).toBe(false);
	});

	it.each([
		true,
		false,
	])("suggests only the new words when the owner rejected such a suggestion and wrote on from it (answered: %s)", async (isAnswered) => {
		const s = await setup();
		await (await s.open(REVIEWER)).replace("quiet", "still");
		const [branch] = await s.branches();
		if (!branch) throw new Error("No open branch");
		const left = TEXT.replace("quiet", "still");
		await s.headWasLeftOn(branch.headNodeId, left);
		await s.reject();
		const visit = await s.open(REVIEWER);
		await s.ownerWrites(left.replace("still", "calm"));
		await visit.replace("boats", "yachts");
		await visit.replace("yachts", "sloops", isAnswered);
		await visit.replace("sloops", "ships");

		const [later] = await s.branches();
		if (!later) throw new Error("No open branch");
		expect((await s.diff(later._id)).hasConflicts).toBe(false);
		expect((await s.open(REVIEWER)).markdown).toBe(
			TEXT.replace("quiet", "calm").replace("boats", "ships"),
		);
	});

	it("saves words written on such a suggestion after the owner wrote on from it", async () => {
		const s = await setup();
		await s.share(OTHER.email, "suggester");
		await (await s.open(REVIEWER)).replace("quiet", "still");
		const [branch] = await s.branches();
		if (!branch) throw new Error("No open branch");
		const left = TEXT.replace("quiet", "still");
		await s.headWasLeftOn(branch.headNodeId, left);

		const visit = await s.open(OTHER);
		await s.ownerWrites(left.replace("boats", "ships"));
		await visit.replace("gulls", "crows");
		expect((await s.open(OTHER)).markdown).toBe(
			left.replace("boats", "ships").replace("gulls", "crows"),
		);
	});

	it("starts such words from that suggestion, also when an older page sends them", async () => {
		const s = await setup();
		await s.append(REVIEWER, s.nodeBeforeShare, "Suggested. ");
		const [branch] = await s.branches();
		if (!branch) throw new Error("No open branch");
		const left = `Suggested. ${BEFORE_SHARE}`;
		await s.headWasLeftOn(branch.headNodeId, left);
		await s.share(OTHER.email, "suggester");

		const { nodeId } = await s.append(OTHER, branch.headNodeId, "One. ");
		await s.append(OTHER, nodeId, "Two. ");
		await s.append(OTHER, nodeId, "Three. ");
		expect((await s.open(OTHER)).markdown).toBe(`Three. One. ${left}`);
	});

	it("returns no unsaved owner text that an accepted suggestion replaced", async () => {
		const s = await setup();
		await s.share(OTHER.email, "suggester");
		await (await s.open(REVIEWER)).replace("Nobody told the gulls.", "Hush.");
		await s.savesDraft(TEXT.replace("Nobody told the gulls.", "A secret."));
		expect(await s.acceptsReviewersVersion()).toContain("Hush.");

		const replaced = await s.parentOf(s.ownerHead());
		await s.append(OTHER, replaced, "x\n".repeat(260));
		expect(JSON.stringify(await s.read(OTHER))).not.toContain("A secret.");
	});

	it("starts from the owner's text after a rejection", async () => {
		const s = await setup();
		await (await s.open(REVIEWER)).replace("quiet", "still");
		await s.reject();
		expect((await s.open(REVIEWER)).markdown).toBe(TEXT);
	});
});

describe("what a grantee can read", () => {
	it("returns no other reviewer's suggestions", async () => {
		const s = await setup();
		await s.share(OTHER.email, "suggester");
		await (await s.open(REVIEWER)).replace("quiet", "still");
		const seen = await s.read(OTHER);
		expect(seen.suggestions).toBeNull();
		expect(JSON.stringify(seen)).not.toContain("still");
	});

	it("refuses a suggestion written on another reviewer's or the assistant's node", async () => {
		const s = await setup();
		await s.share(OTHER.email, "suggester");
		await (await s.open(REVIEWER)).replace("quiet", "still");
		const { nodeId } = await s.assistantSuggests(`${TEXT} Private.`);
		const reviewerNode = (await s.branches()).find(
			(branch) => branch.reviewerUserId === REVIEWER.subject,
		)?.headNodeId;
		if (!reviewerNode) throw new Error("No reviewer branch");
		for (const parent of [reviewerNode, nodeId]) {
			await expect(s.append(OTHER, parent, "")).rejects.toThrow(
				"Parent node not found",
			);
		}
		expect((await s.read(OTHER)).suggestions).toBeNull();
	});

	it.each([
		["merges", ""],
		["is too large to merge", "x\n".repeat(1001)],
	])("returns no text from before the share when a suggestion on it %s", async (_, insert) => {
		const s = await setup();
		await s.ownerWrites(`Salary note.\n\n${TEXT}`);
		const secretNode = s.ownerHead();
		await s.ownerWrites(TEXT);
		await s.share(OTHER.email, "suggester");
		await s.append(OTHER, secretNode, insert);
		const seen = await s.read(OTHER);
		expect(seen.suggestions).toBeNull();
		expect(JSON.stringify(seen)).not.toContain("Salary note");
	});

	it("keeps a suggestion from a page opened before the owner's latest edit", async () => {
		const s = await setup();
		const session = await s.open(REVIEWER);
		await s.ownerWrites(TEXT.replace("Nobody", "No one"));
		await session.replace("quiet", "still");
		expect((await s.open(REVIEWER)).markdown).toBe(
			TEXT.replace("Nobody", "No one").replace("quiet", "still"),
		);
	});

	it("returns none of the owner's older text, wordings or cut passages", async () => {
		const s = await setup();
		await (await s.open(REVIEWER)).replace("stayed in", "stayed home");
		const writing = JSON.stringify({
			version: 1,
			alternatives: [
				{
					id: "g",
					scope: "word",
					location: TEXT.indexOf("quiet"),
					length: 5,
					candidates: [
						{ id: "a", text: "quiet", author: "human" },
						{ id: "b", text: "private wording", author: "human" },
					],
					activeId: "a",
					detached: false,
				},
			],
		});
		await s.ownerWrites(
			`${TEXT}\n\nA passage the owner removed later.`,
			writing,
		);
		await s.ownerWrites(TEXT);
		const seen = await s.read(REVIEWER);
		expect(Object.keys(seen).sort()).toEqual([
			"baseNodeId",
			"markdown",
			"suggestions",
			"title",
		]);
		expect(Object.keys(seen.suggestions ?? {}).sort()).toEqual([
			"baseMarkdown",
			"baseNodeId",
			"headNodeId",
			"markdown",
		]);
		expect(JSON.stringify(seen)).not.toContain("private wording");
		expect(JSON.stringify(seen)).not.toContain("removed later");
	});

	it.each([
		"recoversDraft",
		"savesDiverged",
	] as const)("returns neither a stored text that was never current nor the version it starts from (%s)", async (stores) => {
		const s = await setup();
		const stray = await s[stores](
			s.nodeBeforeShare,
			BEFORE_SHARE,
			`${BEFORE_SHARE}\n\nA private note.`,
		);
		for (const nodeId of [stray, s.nodeBeforeShare]) {
			await s.append(REVIEWER, nodeId, "Probe. ");
			expect((await s.read(REVIEWER)).suggestions).toBeNull();
		}
	});

	it("returns only the owner's text to a commenter", async () => {
		const s = await setup();
		await (await s.open(REVIEWER)).replace("quiet", "still");
		await s.share(REVIEWER.email, "commenter");
		const seen = await s.read(REVIEWER);
		expect(seen.markdown).toBe(TEXT);
		expect(seen.suggestions).toBeNull();
	});
});
