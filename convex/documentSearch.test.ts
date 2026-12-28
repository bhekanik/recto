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
	SUGGESTER,
} from "./backend.testing";
import { SUMMARY_BACKFILL, syncDocumentSummary } from "./documentSummaries";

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

it("refuses shared documents while the owner is deleting their account, while keeping the reviewer's own hits", async () => {
	const t = limitedBackend();
	const shared = await createDraft(t, "zebrafinch secret", OWNER);
	const commenterOwn = await createDraft(t, "zebrafinch own", COMMENTER);
	const suggesterOwn = await createDraft(t, "zebrafinch own", SUGGESTER);
	const owner = t.withIdentity(OWNER);
	await owner.mutation(api.review.addShare, {
		documentId: shared.documentId,
		email: COMMENTER.email,
		role: "commenter",
	});
	await owner.mutation(api.review.addShare, {
		documentId: shared.documentId,
		email: SUGGESTER.email,
		role: "suggester",
	});

	await t.run(async (ctx) => {
		await ctx.db.insert("accountDeletions", {
			userId: OWNER.subject,
			startedAt: 1,
			updatedAt: 1,
			phase: "rows",
		});
	});

	const commenter = t.withIdentity(COMMENTER);
	const suggester = t.withIdentity(SUGGESTER);

	expect(
		await commenter.query(api.review.searchDocuments, {
			documentIds: [shared.documentId],
			text: "zebrafinch",
		}),
	).toEqual({ ids: [], checked: 1 });
	expect(
		await commenter.query(api.review.searchDocuments, {
			documentIds: [shared.documentId, commenterOwn.documentId],
			text: "zebrafinch",
		}),
	).toEqual({ ids: [commenterOwn.documentId], checked: 2 });

	expect(
		await suggester.query(api.review.searchDocuments, {
			documentIds: [shared.documentId],
			text: "zebrafinch",
		}),
	).toEqual({ ids: [], checked: 1 });
	expect(
		await suggester.query(api.review.searchDocuments, {
			documentIds: [shared.documentId, suggesterOwn.documentId],
			text: "zebrafinch",
		}),
	).toEqual({ ids: [suggesterOwn.documentId], checked: 2 });
});

it("short-circuits documentMatcher on title matches without scanning the body", () => {
	const match = documentMatcher("  CAFÉ\tdraft ");
	let readBody = false;
	const doc = {
		title: "Draft Cafe\u0301",
		get markdown() {
			readBody = true;
			return "unused";
		},
	};
	expect(match(doc.title)).toBe(true);
	expect(readBody).toBe(false);
	expect(match("Draft", "Cafe\u0301 noir")).toBe(true);
	expect(match("Draft", "plain")).toBe(false);
});

it("searches owned documents via the body search index and isolates users", async () => {
	const t = limitedBackend();
	const matchBody = await createDraft(t, "Cafe\u0301 xylophone_needle", OWNER);
	const matchTitle = await createDraft(t, "unrelated text", OWNER);
	const miss = await createDraft(t, "nothing here", OWNER);
	await createDraft(t, "xylophone_needle secret", STRANGER);

	const owner = t.withIdentity(OWNER);
	const stranger = t.withIdentity(STRANGER);
	await owner.mutation(api.documents.rename, {
		documentId: matchTitle.documentId,
		title: "Xylophone Notes",
	});

	expect(
		await owner.query(api.review.searchOwnedDocuments, {
			text: "xylophone_needle",
		}),
	).toEqual({ ids: [], complete: false });

	await t.run(async (ctx) => {
		await ctx.db.insert("migrationProgress", {
			name: SUMMARY_BACKFILL,
			cursor: 0,
			done: true,
			updatedAt: 1,
		});
	});

	const byBody = await owner.query(api.review.searchOwnedDocuments, {
		text: "xylophone_needle",
	});
	expect(byBody).toEqual({ ids: [matchBody.documentId], complete: true });

	const acrossTitleAndBody = await owner.query(
		api.review.searchOwnedDocuments,
		{ text: "  CAFÉ\tDraF " },
	);
	expect(acrossTitleAndBody).toEqual({
		ids: [matchBody.documentId],
		complete: true,
	});

	const byTitleOnly = await owner.query(api.review.searchOwnedDocuments, {
		text: "xylophone notes",
	});
	expect(byTitleOnly).toEqual({ ids: [matchTitle.documentId], complete: true });

	const strangerHits = await stranger.query(api.review.searchOwnedDocuments, {
		text: "xylophone_needle",
	});
	expect(strangerHits.ids).not.toContain(matchBody.documentId);
	expect(strangerHits.ids).not.toContain(miss.documentId);
	expect(strangerHits.ids).toHaveLength(1);

	await expect(
		owner.query(api.review.searchOwnedDocuments, { text: "\u0301" }),
	).rejects.toThrow("Invalid document search");
});

it("matches NFC diacritics, stale heads, and reports incomplete past the query subset cap", async () => {
	const t = limitedBackend();
	await t.run(async (ctx) => {
		await ctx.db.insert("migrationProgress", {
			name: SUMMARY_BACKFILL,
			cursor: 0,
			done: true,
			updatedAt: 1,
		});
	});
	const accented = await createDraft(t, "Café über notes", OWNER);
	const stale = await createDraft(t, "secret_in_node_only", OWNER);
	await t.run(async (ctx) => {
		await ctx.db.patch(stale.documentId, {
			markdown: "stale old body",
			markdownHeadNodeId: "older-node",
		});
		const doc = await ctx.db.get(stale.documentId);
		if (doc) await syncDocumentSummary(ctx, doc);
	});

	const owner = t.withIdentity(OWNER);
	expect(
		await owner.query(api.review.searchOwnedDocuments, { text: "cafe" }),
	).toEqual({ ids: [accented.documentId], complete: true });
	expect(
		await owner.query(api.review.searchOwnedDocuments, { text: "uber" }),
	).toEqual({ ids: [accented.documentId], complete: true });
	expect(
		await owner.query(api.review.searchOwnedDocuments, {
			text: "cafe\u0301",
		}),
	).toEqual({ ids: [accented.documentId], complete: true });
	expect(
		await owner.query(api.review.searchOwnedDocuments, {
			text: "secret_in_node_only",
		}),
	).toEqual({ ids: [stale.documentId], complete: true });

	for (let i = 0; i < 9; i++) {
		const d = await createDraft(t, "body text", OWNER);
		await owner.mutation(api.documents.rename, {
			documentId: d.documentId,
			title: `tag${i}`,
		});
	}
	const manySubsets = await owner.query(api.review.searchOwnedDocuments, {
		text: "tag0 tag1 tag2 tag3 tag4 tag5 tag6 tag7 tag8",
	});
	expect(manySubsets.complete).toBe(false);
});

it("handles accented token overflow cleanly without throwing and still matches", async () => {
	const t = limitedBackend();
	await t.run(async (ctx) => {
		await ctx.db.insert("migrationProgress", {
			name: SUMMARY_BACKFILL,
			cursor: 0,
			done: true,
			updatedAt: 1,
		});
	});
	const manyAccented = Array.from(
		{ length: 6_500 },
		(_, i) => `café_${i}_über`,
	).join(" ");
	const body = `${manyAccented} final_crème_needle`;
	const overflowDoc = await createDraft(t, body, OWNER);
	const summary = await t.run((ctx) =>
		ctx.db
			.query("documentSummaries")
			.withIndex("by_document", (q) =>
				q.eq("documentId", overflowDoc.documentId),
			)
			.unique(),
	);
	const accentedRow = await t.run((ctx) =>
		ctx.db
			.query("documentAccentedIndex")
			.withIndex("by_document", (q) =>
				q.eq("documentId", overflowDoc.documentId),
			)
			.unique(),
	);
	expect(summary?.accentedTokens).toBeUndefined();
	expect(summary?.accentedIndexed).toBe(true);
	expect(summary?.accentedOverflow).toBe(true);
	expect(accentedRow).toBeNull();

	const owner = t.withIdentity(OWNER);
	const result = await owner.query(api.review.searchOwnedDocuments, {
		text: "final_creme_needle",
	});
	expect(result).toEqual({ ids: [overflowDoc.documentId], complete: true });
});

it("stores accented tokens only in documentAccentedIndex and cleans up legacy summaries", async () => {
	const t = limitedBackend();
	await t.run(async (ctx) => {
		await ctx.db.insert("migrationProgress", {
			name: SUMMARY_BACKFILL,
			cursor: 0,
			done: true,
			updatedAt: 1,
		});
	});
	const accented = await createDraft(t, "Café résumé", OWNER);
	const ascii = await createDraft(t, "plain ascii draft", OWNER);

	const initial = await t.run(async (ctx) => ({
		accentedSummary: await ctx.db
			.query("documentSummaries")
			.withIndex("by_document", (q) => q.eq("documentId", accented.documentId))
			.unique(),
		accentedIndex: await ctx.db
			.query("documentAccentedIndex")
			.withIndex("by_document", (q) => q.eq("documentId", accented.documentId))
			.unique(),
		asciiSummary: await ctx.db
			.query("documentSummaries")
			.withIndex("by_document", (q) => q.eq("documentId", ascii.documentId))
			.unique(),
		asciiIndex: await ctx.db
			.query("documentAccentedIndex")
			.withIndex("by_document", (q) => q.eq("documentId", ascii.documentId))
			.unique(),
	}));
	expect(initial.accentedSummary?.accentedTokens).toBeUndefined();
	expect(initial.accentedSummary?.accentedIndexed).toBe(true);
	expect(initial.accentedIndex?.accentedTokens).toContain("cafe");
	expect(initial.asciiSummary?.accentedTokens).toBeUndefined();
	expect(initial.asciiSummary?.accentedIndexed).toBe(true);
	expect(initial.asciiIndex).toBeNull();

	const owner = t.withIdentity(OWNER);
	const doc = await owner.query(api.documents.get, {
		documentId: accented.documentId,
	});
	await owner.mutation(api.documents.updateMarkdown, {
		documentId: accented.documentId,
		markdown: "plain text now",
		wordCount: 3,
		expectedUpdatedAt: doc?.updatedAt ?? 0,
		expectedHeadNodeId: accented.nodeId,
	});
	expect(
		await t.run((ctx) =>
			ctx.db
				.query("documentAccentedIndex")
				.withIndex("by_document", (q) =>
					q.eq("documentId", accented.documentId),
				)
				.unique(),
		),
	).toBeNull();

	const legacy = await createDraft(t, "Crème brûlée", OWNER);
	await t.run(async (ctx) => {
		const summary = await ctx.db
			.query("documentSummaries")
			.withIndex("by_document", (q) => q.eq("documentId", legacy.documentId))
			.unique();
		const indexRow = await ctx.db
			.query("documentAccentedIndex")
			.withIndex("by_document", (q) => q.eq("documentId", legacy.documentId))
			.unique();
		if (summary) {
			await ctx.db.patch(summary._id, {
				accentedTokens: "creme brulee",
				accentedIndexed: undefined,
			});
		}
		if (indexRow) await ctx.db.delete(indexRow._id);
	});
	expect(
		await owner.query(api.review.searchOwnedDocuments, { text: "creme" }),
	).toEqual({ ids: [legacy.documentId], complete: true });

	await t.run(async (ctx) => {
		const row = await ctx.db.get(legacy.documentId);
		if (row) await syncDocumentSummary(ctx, row);
	});
	const refreshed = await t.run(async (ctx) => ({
		summary: await ctx.db
			.query("documentSummaries")
			.withIndex("by_document", (q) => q.eq("documentId", legacy.documentId))
			.unique(),
		indexRow: await ctx.db
			.query("documentAccentedIndex")
			.withIndex("by_document", (q) => q.eq("documentId", legacy.documentId))
			.unique(),
	}));
	expect(refreshed.summary?.accentedTokens).toBeUndefined();
	expect(refreshed.summary?.accentedIndexed).toBe(true);
	expect(refreshed.indexRow?.accentedTokens).toContain("creme");
});

it("falls back for symbol-only and CJK queries while keeping Latin and accented queries indexed", async () => {
	const t = limitedBackend();
	await t.run(async (ctx) => {
		await ctx.db.insert("migrationProgress", {
			name: SUMMARY_BACKFILL,
			cursor: 0,
			done: true,
			updatedAt: 1,
		});
	});
	const draft = await createDraft(
		t,
		"Café river --> 日本語テスト xylophone_needle",
		OWNER,
	);
	const owner = t.withIdentity(OWNER);

	expect(
		await owner.query(api.review.searchOwnedDocuments, { text: "-->" }),
	).toEqual({ ids: [], complete: false });
	expect(
		await owner.query(api.review.searchOwnedDocuments, { text: "テスト" }),
	).toEqual({ ids: [], complete: false });
	expect(
		await owner.query(api.review.searchOwnedDocuments, { text: "river -->" }),
	).toEqual({ ids: [], complete: false });
	expect(
		await owner.query(api.review.searchOwnedDocuments, { text: "日本語" }),
	).toEqual({ ids: [], complete: false });

	expect(
		await owner.query(api.review.searchDocuments, {
			documentIds: [draft.documentId],
			text: "-->",
		}),
	).toEqual({ ids: [draft.documentId], checked: 1 });
	expect(
		await owner.query(api.review.searchDocuments, {
			documentIds: [draft.documentId],
			text: "テスト",
		}),
	).toEqual({ ids: [draft.documentId], checked: 1 });

	expect(
		await owner.query(api.review.searchOwnedDocuments, { text: "cafe" }),
	).toEqual({ ids: [draft.documentId], complete: true });
	expect(
		await owner.query(api.review.searchOwnedDocuments, {
			text: "xylophone_needle",
		}),
	).toEqual({ ids: [draft.documentId], complete: true });
});

it("keeps documents.list under 256 KiB and searchOwnedDocuments complete across heavily accented libraries", async () => {
	const seedAccentedLibrary = async (t: ReturnType<typeof limitedBackend>) => {
		await t.run(async (ctx) => {
			await ctx.db.insert("migrationProgress", {
				name: SUMMARY_BACKFILL,
				cursor: 0,
				done: true,
				updatedAt: 1,
			});
		});
		const docIds: Id<"documents">[] = [];
		for (let i = 0; i < 80; i++) {
			const tokens = Array.from(
				{ length: 1_500 },
				(_, k) => `café_${i}_${k}_résumé`,
			).join(" ");
			const id = await t.run(async (ctx) => {
				const inserted = await ctx.db.insert("documents", {
					userId: OWNER.subject,
					title: `Doc ${i}`,
					titleMode: "derived",
					markdown: tokens,
					wordCount: 1_500,
					currentNodeId: "root",
					markdownHeadNodeId: "root",
					rootNodeId: "root",
					createdAt: i,
					updatedAt: i,
				});
				const doc = await ctx.db.get(inserted);
				if (doc) await syncDocumentSummary(ctx, doc);
				return inserted;
			});
			docIds.push(id);
		}
		return docIds;
	};

	const listBackend = limitedBackend({ bytesRead: 256 * 1024 });
	await seedAccentedLibrary(listBackend);
	const listed = await listBackend
		.withIdentity(OWNER)
		.query(api.documents.list, {});
	expect(listed).toHaveLength(80);

	const searchBackend = limitedBackend({ bytesRead: 3 * 1024 * 1024 });
	const docIds = await seedAccentedLibrary(searchBackend);
	const found = await searchBackend
		.withIdentity(OWNER)
		.query(api.review.searchOwnedDocuments, {
			text: "cafe_79_0_resume",
		});
	expect(found).toEqual({ ids: [docIds[79]], complete: true });
});

it("stops cleanly before stale unindexedIds when already-seen accented hits exhaust read room", async () => {
	const t = limitedBackend({ bytesRead: 2_200_000 });
	await t.run(async (ctx) => {
		await ctx.db.insert("migrationProgress", {
			name: SUMMARY_BACKFILL,
			cursor: 0,
			done: true,
			updatedAt: 1,
		});
	});

	const titleIds: Id<"documents">[] = [];
	for (let i = 0; i < 4; i++) {
		const tokens = `café ${Array.from(
			{ length: 2_000 },
			(_, k) => `résumé_${i}_${k}_crème`,
		).join(" ")}`;
		const id = await t.run(async (ctx) => {
			const inserted = await ctx.db.insert("documents", {
				userId: OWNER.subject,
				title: `Café ${i}`,
				titleMode: "manual",
				markdown: tokens,
				wordCount: 2_001,
				currentNodeId: "root",
				markdownHeadNodeId: "root",
				rootNodeId: "root",
				createdAt: i,
				updatedAt: i,
			});
			const doc = await ctx.db.get(inserted);
			if (doc) await syncDocumentSummary(ctx, doc);
			return inserted;
		});
		titleIds.push(id);
	}

	await t.run(async (ctx) => {
		const staleId = await ctx.db.insert("documents", {
			userId: OWNER.subject,
			title: "Unrelated stale draft",
			titleMode: "manual",
			markdown: "stale body",
			wordCount: 2,
			currentNodeId: "root",
			markdownHeadNodeId: "older-node",
			rootNodeId: "root",
			createdAt: 10,
			updatedAt: 10,
		});
		await ctx.db.insert("docNodes", {
			documentId: staleId,
			nodeId: "root",
			parentNodeId: null,
			patch: JSON.stringify({ from: 0, to: 0, insert: "fresh body" }),
			snapshot: "fresh body",
			selection: null,
			origin: "device",
			createdAt: 10,
		});
		const doc = await ctx.db.get(staleId);
		if (doc) await syncDocumentSummary(ctx, doc);
	});

	const result = await t
		.withIdentity(OWNER)
		.query(api.review.searchOwnedDocuments, { text: "cafe" });
	expect(result.complete).toBe(false);
	expect(new Set(result.ids)).toEqual(new Set(titleIds));
});
