import { expect, it } from "vitest";
import { documentMatcher } from "../lib/studio/document-search";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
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

it("matches nothing and rejects combining-mark-only queries", async () => {
	const match = documentMatcher("\u0301");
	expect(match("Draft", "Alpha one")).toBe(false);
	expect(match("Café", "Cafe\u0301")).toBe(false);

	const t = limitedBackend();
	const { documentId } = await createDraft(t, "Alpha one");
	const owner = t.withIdentity(OWNER);
	await expect(
		owner.query(api.review.searchDocuments, {
			documentIds: [documentId],
			text: "\u0301",
		}),
	).rejects.toThrow("Invalid document search");
});

it("keeps checked count independent of an unauthorised document's size", async () => {
	const t = limitedBackend({ bytesRead: 16 * 1024 * 1024 });
	const small = await createDraft(t, "small", OWNER);
	const big = await createDraft(t, "x".repeat(400_000), OWNER);
	const mine: Id<"documents">[] = [];
	for (let i = 0; i < 40; i++) {
		mine.push((await createDraft(t, "y".repeat(400_000), STRANGER)).documentId);
	}
	const stranger = t.withIdentity(STRANGER);
	const withSmall = await stranger.query(api.review.searchDocuments, {
		documentIds: [small.documentId, ...mine],
		text: "zzz",
	});
	const withBig = await stranger.query(api.review.searchDocuments, {
		documentIds: [big.documentId, ...mine],
		text: "zzz",
	});
	expect(withSmall).toEqual(withBig);
	expect(withSmall.ids).toEqual([]);
	expect(withSmall.checked).toBeGreaterThan(1);

	const sockpuppet = {
		subject: "sockpuppet-user",
		email: "sockpuppet@example.com",
	};
	const sockDocs: Id<"documents">[] = [];
	for (let i = 0; i < 40; i++) {
		sockDocs.push(
			(await createDraft(t, "s".repeat(400_000), sockpuppet)).documentId,
		);
	}
	const sockSmall = await stranger.query(api.review.searchDocuments, {
		documentIds: [small.documentId, ...sockDocs],
		text: "zzz",
	});
	const sockBig = await stranger.query(api.review.searchDocuments, {
		documentIds: [big.documentId, ...sockDocs],
		text: "zzz",
	});
	expect(sockSmall).toEqual({ ids: [], checked: 41 });
	expect(sockBig).toEqual({ ids: [], checked: 41 });

	const manySmall: Id<"documents">[] = [];
	const manyBig: Id<"documents">[] = [];
	for (let i = 0; i < 63; i++) {
		manySmall.push((await createDraft(t, "small", OWNER)).documentId);
		manyBig.push((await createDraft(t, "b".repeat(400_000), OWNER)).documentId);
	}
	expect(
		await stranger.query(api.review.searchDocuments, {
			documentIds: manySmall,
			text: "zzz",
		}),
	).toEqual({ ids: [], checked: 63 });
	expect(
		await stranger.query(api.review.searchDocuments, {
			documentIds: manyBig,
			text: "zzz",
		}),
	).toEqual({ ids: [], checked: 63 });

	expect(
		await stranger.query(api.review.searchDocuments, {
			documentIds: Array(64).fill(small.documentId),
			text: "zzz",
		}),
	).toEqual({ ids: [], checked: 64 });
	expect(
		await stranger.query(api.review.searchDocuments, {
			documentIds: Array(64).fill(big.documentId),
			text: "zzz",
		}),
	).toEqual({ ids: [], checked: 64 });
});
