import type { GenericMutationCtx, GenericQueryCtx } from "convex/server";
import { extractAccentedTokens } from "../lib/studio/document-search";
import type { DataModel, Doc, Id } from "./_generated/dataModel";

type QueryCtx = GenericQueryCtx<DataModel>;
type MutationCtx = GenericMutationCtx<DataModel>;

export const SUMMARY_BACKFILL = "backfillDocumentSummaries";

function findSummary(ctx: QueryCtx | MutationCtx, documentId: Id<"documents">) {
	return ctx.db
		.query("documentSummaries")
		.withIndex("by_document", (q) => q.eq("documentId", documentId))
		.unique();
}

function findAccentedIndex(
	ctx: QueryCtx | MutationCtx,
	documentId: Id<"documents">,
) {
	return ctx.db
		.query("documentAccentedIndex")
		.withIndex("by_document", (q) => q.eq("documentId", documentId))
		.unique();
}

export async function storedDocumentFacts(
	ctx: QueryCtx,
	documentId: Id<"documents">,
): Promise<Pick<
	Doc<"documents">,
	"userId" | "title" | "wordCount" | "updatedAt"
> | null> {
	return (await findSummary(ctx, documentId)) ?? (await ctx.db.get(documentId));
}

function findOwner(ctx: QueryCtx | MutationCtx, documentId: Id<"documents">) {
	return ctx.db
		.query("documentOwners")
		.withIndex("by_document", (q) => q.eq("documentId", documentId))
		.unique();
}

export async function storedDocumentOwner(
	ctx: QueryCtx,
	documentId: Id<"documents">,
): Promise<string | null> {
	return (await findOwner(ctx, documentId))?.userId ?? null;
}

export async function storedDocumentTitle(
	ctx: QueryCtx,
	documentId: Id<"documents">,
): Promise<string | null> {
	return (await findSummary(ctx, documentId))?.title ?? null;
}

export async function syncDocumentSummary(
	ctx: MutationCtx,
	doc: Doc<"documents">,
): Promise<void> {
	const owner = await findOwner(ctx, doc._id);
	if (!owner) {
		await ctx.db.insert("documentOwners", {
			documentId: doc._id,
			userId: doc.userId,
		});
	} else if (owner.userId !== doc.userId) {
		await ctx.db.patch(owner._id, { userId: doc.userId });
	}
	const isFreshRoot =
		doc.markdownHeadNodeId === undefined &&
		doc.rootNodeId !== undefined &&
		doc.currentNodeId === doc.rootNodeId &&
		doc.markdown === "";
	const accented = extractAccentedTokens(doc.title, doc.markdown);
	const existingAccented = await findAccentedIndex(ctx, doc._id);
	if (accented.tokens.length > 0) {
		if (!existingAccented) {
			await ctx.db.insert("documentAccentedIndex", {
				documentId: doc._id,
				userId: doc.userId,
				accentedTokens: accented.tokens,
			});
		} else if (
			existingAccented.userId !== doc.userId ||
			existingAccented.accentedTokens !== accented.tokens
		) {
			await ctx.db.patch(existingAccented._id, {
				userId: doc.userId,
				accentedTokens: accented.tokens,
			});
		}
	} else if (existingAccented) {
		await ctx.db.delete(existingAccented._id);
	}
	const next = {
		documentId: doc._id,
		userId: doc.userId,
		title: doc.title,
		titleMode: doc.titleMode ?? ("manual" as const),
		wordCount: doc.wordCount,
		updatedAt: doc.updatedAt,
		documentUuid: doc.documentUuid,
		accentedTokens: undefined,
		accentedIndexed: true,
		accentedOverflow: accented.overflow ? true : undefined,
		staleMarkdown:
			!isFreshRoot && doc.markdownHeadNodeId !== doc.currentNodeId
				? true
				: undefined,
	};
	const existing = await findSummary(ctx, doc._id);
	if (!existing) {
		await ctx.db.insert("documentSummaries", next);
		return;
	}
	if (
		existing.userId === next.userId &&
		existing.title === next.title &&
		existing.titleMode === next.titleMode &&
		existing.wordCount === next.wordCount &&
		existing.updatedAt === next.updatedAt &&
		existing.documentUuid === next.documentUuid &&
		existing.accentedTokens === undefined &&
		existing.accentedIndexed === next.accentedIndexed &&
		existing.accentedOverflow === next.accentedOverflow &&
		existing.staleMarkdown === next.staleMarkdown
	) {
		return;
	}
	await ctx.db.patch(existing._id, next);
}

export async function syncDocumentSummaryById(
	ctx: MutationCtx,
	documentId: string,
): Promise<void> {
	const id = ctx.db.normalizeId("documents", documentId);
	const doc = id && (await ctx.db.get(id));
	if (doc) await syncDocumentSummary(ctx, doc);
}

export async function removeDocumentSummary(
	ctx: MutationCtx,
	documentId: Id<"documents">,
): Promise<void> {
	const summary = await findSummary(ctx, documentId);
	if (summary) await ctx.db.delete(summary._id);
	const accented = await findAccentedIndex(ctx, documentId);
	if (accented) await ctx.db.delete(accented._id);
	const owner = await findOwner(ctx, documentId);
	if (owner) await ctx.db.delete(owner._id);
}

export async function listDocumentSummaries(
	ctx: QueryCtx,
	userId: string,
): Promise<Doc<"documentSummaries">[] | null> {
	const backfill = await ctx.db
		.query("migrationProgress")
		.withIndex("by_name", (q) => q.eq("name", SUMMARY_BACKFILL))
		.unique();
	if (!backfill?.done) return null;
	return await ctx.db
		.query("documentSummaries")
		.withIndex("by_user_updated", (q) => q.eq("userId", userId))
		.order("desc")
		.collect();
}
