import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
	type Backend,
	COMMENTER,
	comment,
	createDraft,
	limitedBackend,
	OWNER,
	SUGGESTER,
} from "./backend.testing";

afterEach(() => {
	vi.useRealTimers();
});

async function sharedDraft() {
	const t = limitedBackend();
	const { documentId } = await createDraft(t, "Draft");
	const owner = t.withIdentity(OWNER);
	for (const { email } of [COMMENTER, SUGGESTER]) {
		await owner.mutation(api.review.addShare, {
			documentId,
			email,
			role: "commenter",
		});
	}
	const post = (who: typeof OWNER, body = "A comment", anchor = comment()) =>
		t
			.withIdentity(who)
			.mutation(api.review.addComment, { documentId, anchor, body });
	return { t, documentId, post };
}

async function addStoredComments(
	t: Backend,
	documentId: Id<"documents">,
	authorUserId: string,
	args: { rows: number; bytes: number; threadParentId?: Id<"comments"> },
): Promise<void> {
	for (let index = 0; index < args.rows; index += 1) {
		await t.run((ctx) =>
			ctx.db.insert("comments", {
				documentId,
				authorUserId,
				authorName: "Reviewer",
				anchor: comment(),
				body: "x".repeat(args.bytes),
				threadParentId: args.threadParentId,
				resolved: false,
				createdAt: index,
			}),
		);
	}
}

const refusal = (code: string) => ({ data: { code } });

describe("the limits on comments", () => {
	it("refuses a comment that is too long, and says so", async () => {
		const { post } = await sharedDraft();
		await expect(post(COMMENTER, "x".repeat(20_001))).rejects.toMatchObject({
			data: {
				code: "too_large",
				message:
					"A comment can be up to 20,000 characters. Make this one shorter, then post it again.",
			},
		});
		for (const anchor of [
			comment("x".repeat(10_001)),
			{ ...comment(), prefix: "x".repeat(1_001) },
			{ ...comment(), suffix: "x".repeat(1_001) },
		]) {
			await expect(post(COMMENTER, "Hi", anchor)).rejects.toMatchObject(
				refusal("too_large"),
			);
		}
		await post(COMMENTER, "x".repeat(20_000));
	});

	it("stops one author, then all reviewers together, but never the owner", async () => {
		const { t, documentId, post } = await sharedDraft();
		await addStoredComments(t, documentId, COMMENTER.subject, {
			rows: 3,
			bytes: 700_000,
		});
		await expect(post(COMMENTER)).rejects.toMatchObject(
			refusal("comments_full"),
		);
		await post(SUGGESTER);

		await addStoredComments(t, documentId, "earlier-reviewer", {
			rows: 9,
			bytes: 700_000,
		});
		await expect(post(SUGGESTER)).rejects.toMatchObject(
			refusal("comments_full"),
		);
		await post(OWNER);
	});

	it("still lists the newest comments when older ones exceed one read", async () => {
		const { t, documentId, post } = await sharedDraft();
		await addStoredComments(t, documentId, COMMENTER.subject, {
			rows: 20,
			bytes: 1_040_000,
		});
		const listed = await t
			.withIdentity(OWNER)
			.query(api.review.listComments, { documentId });
		expect(listed?.length).toBeGreaterThan(5);
		expect(listed?.at(-1)?.createdAt).toBe(19);
		await expect(post(OWNER)).rejects.toMatchObject(refusal("comments_full"));
	});

	it("deletes a thread whose replies exceed one transaction", async () => {
		vi.useFakeTimers();
		const { t, documentId, post } = await sharedDraft();
		const { commentId } = await post(OWNER);
		await addStoredComments(t, documentId, COMMENTER.subject, {
			rows: 20,
			bytes: 1_040_000,
			threadParentId: commentId,
		});
		await t
			.withIdentity(OWNER)
			.mutation(api.review.removeComment, { commentId });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await t.run((ctx) => ctx.db.query("comments").first())).toBeNull();
	});
});
