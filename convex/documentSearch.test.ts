import { expect, it } from "vitest";
import { api } from "./_generated/api";
import {
	COMMENTER,
	createDraft,
	limitedBackend,
	OWNER,
	STRANGER,
} from "./backend.testing";

it("matches every word across title and body and returns only authorised IDs", async () => {
	const t = limitedBackend();
	const { documentId } = await createDraft(t, "Cafe\u0301 noir");
	const other = await createDraft(t, "Café", STRANGER);
	const args = {
		documentIds: [documentId, other.documentId],
		text: "  CAFÉ\tDraF ",
	};
	const owner = t.withIdentity(OWNER);
	const reader = t.withIdentity(COMMENTER);
	expect(await owner.query(api.review.searchDocuments, args)).toEqual({
		ids: [documentId],
		checked: 2,
	});
	expect(
		(
			await owner.query(api.review.searchDocuments, {
				...args,
				text: "cafe absent",
			})
		).ids,
	).toEqual([]);
	expect((await reader.query(api.review.searchDocuments, args)).ids).toEqual(
		[],
	);
	const { shareId } = await owner.mutation(api.review.addShare, {
		documentId,
		email: COMMENTER.email,
		role: "commenter",
	});
	expect((await reader.query(api.review.searchDocuments, args)).ids).toEqual([
		documentId,
	]);
	await owner.mutation(api.review.revokeShare, { shareId });
	expect((await reader.query(api.review.searchDocuments, args)).ids).toEqual(
		[],
	);
});
