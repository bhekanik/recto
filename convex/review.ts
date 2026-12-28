import type {
	GenericMutationCtx,
	GenericQueryCtx,
	UserIdentity,
} from "convex/server";
import { ConvexError, getDocumentSize, type Infer, v } from "convex/values";
import { z } from "zod";
import { isSuggestionOrigin } from "../lib/history/origin";
import { computePatch, encodePatch } from "../lib/history/patch";
import {
	type BranchMerge,
	mergeBranch,
	reviewHunks,
	textEdits,
} from "../lib/review/merge";
import {
	documentMatcher,
	foldSearchText,
	SEARCH_BATCH_SIZE,
	searchWords,
} from "../lib/studio/document-search";
import {
	decodeWritingState,
	mapWritingState,
	materializeWriting,
} from "../lib/writing/state";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
	internalMutation,
	internalQuery,
	mutation,
	query,
} from "./_generated/server";
import { assertNotDeleting, findTombstone } from "./accountGuard";
import { AI_CONSENT_VERSION } from "./ai/consent";
import { aiError } from "./ai/errors";
import { syncBlobReferences } from "./blobReferences";
import {
	COMMENTS_FULL_MESSAGE,
	CommentRoom,
	commentSizeProblem,
	MAX_LISTED_COMMENTS,
} from "./commentLimits";
import {
	SUMMARY_BACKFILL,
	storedDocumentFacts,
	storedDocumentOwner,
	storedDocumentTitle,
} from "./documentSummaries";
import {
	MARKDOWN_TOO_LARGE_MESSAGE,
	MAX_MARKDOWN_LENGTH,
	nextDocumentUpdatedAt,
	refuse,
	requireDocumentTextFits,
	requireId,
	requireOwnedDocument,
	requirePatch,
	requireUserId,
	requireWritingFits,
	utf8Length,
} from "./documents";
import { applyAcceptedHunks, applyPatch, groupHunks } from "./history";
import { HistoryPath, HistoryTooLongError } from "./historyPath";
import { indexNode } from "./nodeReferences";
import { PurgePass } from "./purgePass";
import { hasReadRoom } from "./readRoom";

type QueryCtx = GenericQueryCtx<import("./_generated/dataModel").DataModel>;
type MutationCtx = GenericMutationCtx<
	import("./_generated/dataModel").DataModel
>;

const selectionValidator = v.union(
	v.object({ anchor: v.number(), head: v.number() }),
	v.null(),
);

/**
 * Synthetic attribution for AI-authored review feedback (plan 011). MUST stay in
 * sync with `lib/ai/review.ts` (`AI_REVIEWER_AUTHOR_ID` / `AI_CHAT_MODEL`):
 * these are duplicated literals, not imports. The AI branch's `reviewerUserId`
 * is this synthetic id (there is no Clerk user for the AI), and its nodes carry an
 * `ai:review:<model>` origin so `listOpenBranches` can label + count them.
 */
const AI_REVIEWER_AUTHOR_ID = "ai-reviewer";
const AI_REVIEW_MODEL = "z-ai/glm-5.2";
/** Origin prefix on AI branch nodes — mirrors `aiReviewOrigin()` in lib/ai/review.ts. */
const AI_REVIEW_ORIGIN_PREFIX = "ai:review:";
const ACCEPTED_ORIGIN = "review-accept";
const MAX_CONVEX_DOCUMENT_BYTES = 1_048_576;
const MAX_REOPEN_EDIT_LENGTH = 250;
const LIST_READ_RESERVE = 2 * 1024 * 1024;
const SEARCH_READ_BUDGET = 4 * 1024 * 1024;
const MAX_SEARCH_INDEX_QUERIES = 8;
const SEARCH_INDEX_RESULT_CAP = 1_024;
const HAS_ALNUM_UNICODE = /[\p{L}\p{N}]/u;
const HAS_CJK_SCRIPT =
	/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;
const REPLY_REMOVAL_BATCH = 256;
const MAX_EMAIL_LENGTH = 320;
const MAX_USER_ID_LENGTH = 256;
const MAX_REASON_LENGTH = 2_000;
/** What one open branch can hold: ADR-49 has the arithmetic. */
const MAX_BRANCH_NODES = 6_000;
const MAX_BRANCH_BYTES = 8 * 1024 * 1024;

type NewDocNode = Omit<Doc<"docNodes">, "_id" | "_creationTime">;

function assertDocNodeFits(row: NewDocNode): void {
	if (getDocumentSize(row) > MAX_CONVEX_DOCUMENT_BYTES) {
		refuse("too_large", MARKDOWN_TOO_LARGE_MESSAGE);
	}
}

const aiReviewSummarySchema = z.object({
	commentsPlaced: z.number(),
	commentsTotal: z.number(),
	commentsDropped: z.number(),
	editsPlaced: z.number(),
	editsTotal: z.number(),
	editsDropped: z.number(),
	branchId: z.string().nullable(),
});

/** Role rank for access comparisons. Owner outranks all grantees. */
const ROLE_RANK = { commenter: 1, suggester: 2, owner: 3 } as const;
type AccessRole = keyof typeof ROLE_RANK;
type GranteeRole = "commenter" | "suggester";

async function usersAreBlocked(
	ctx: QueryCtx | MutationCtx,
	left: string,
	right: string,
): Promise<boolean> {
	if (left === right || right === AI_REVIEWER_AUTHOR_ID) return false;
	const [leftBlocks, rightBlocks] = await Promise.all([
		ctx.db
			.query("userBlocks")
			.withIndex("by_blocker_blocked", (q) =>
				q.eq("blockerUserId", left).eq("blockedUserId", right),
			)
			.unique(),
		ctx.db
			.query("userBlocks")
			.withIndex("by_blocker_blocked", (q) =>
				q.eq("blockerUserId", right).eq("blockedUserId", left),
			)
			.unique(),
	]);
	return leftBlocks !== null || rightBlocks !== null;
}

/** Rough word count for the accept write; the client recomputes precisely. */
function roughWordCount(markdown: string): number {
	const trimmed = markdown.trim();
	return trimmed ? trimmed.split(/\s+/).length : 0;
}

/**
 * Prettify a model id's last path segment into a short display label —
 * `"z-ai/glm-5.2"` → `"GLM 5.2"`. Duplicated from `modelLabel` in lib/ai/review.ts
 * and kept identical so the AI reviewer's name
 * matches between the review surface and the AI review panel.
 */
function aiModelLabel(model: string): string {
	const last = model.split("/").pop() ?? model;
	return last
		.replace(/[-_]+/g, " ")
		.trim()
		.split(" ")
		.filter(Boolean)
		.map((token) => (/^[a-z]+$/i.test(token) ? token.toUpperCase() : token))
		.join(" ");
}

type DocumentAccess = {
	doc: Doc<"documents">;
	role: AccessRole;
	userId: string;
	accessSince: number;
	sharedHeadNodeId?: string;
};

/**
 * The email an invite can match, or "" for none. An address the account says it
 * has not proved never matches; a token without the claim still does (ADR-49).
 */
function invitedEmail(identity: UserIdentity): string {
	if (identity.emailVerified === false) return "";
	return (identity.email ?? "").toLowerCase();
}

/** Whether an email match may use this share: once bound, only its own user. */
function isOpenTo(share: Doc<"documentShares">, userId: string): boolean {
	return share.granteeUserId === undefined || share.granteeUserId === userId;
}

/**
 * The caller's share of a document: bound to their id, or an unclaimed invite.
 * Null once its owner is deleting their account (ADR-53).
 */
async function findShare(
	ctx: QueryCtx | MutationCtx,
	documentId: Id<"documents">,
	identity: UserIdentity,
): Promise<Doc<"documentShares"> | null> {
	const userId = identity.subject;
	const bound = await ctx.db
		.query("documentShares")
		.withIndex("by_grantee_user", (q) => q.eq("granteeUserId", userId))
		.filter((q) => q.eq(q.field("documentId"), documentId))
		.first();
	const email = invitedEmail(identity);
	const invite =
		bound || !email
			? null
			: await ctx.db
					.query("documentShares")
					.withIndex("by_grantee_email", (q) => q.eq("granteeEmail", email))
					.filter((q) => q.eq(q.field("documentId"), documentId))
					.first();
	const share = bound ?? (invite && isOpenTo(invite, userId) ? invite : null);
	if (!share || (await findTombstone(ctx, share.ownerUserId))) return null;
	return share;
}

/**
 * Resolve the caller's access to a document: owner outranks all grantees,
 * otherwise an invite-based share (by resolved user id, falling back to email).
 * Null when the caller lacks `minRole`, whatever the reason.
 *
 * In a mutation ctx an email-matched share with no `granteeUserId` is patched to
 * cache the caller's id (resolve-on-first-access). A query ctx cannot write, so
 * it skips the patch and resolves lazily on the next mutation.
 */
async function findDocumentAccess(
	ctx: QueryCtx | MutationCtx,
	documentId: Id<"documents">,
	minRole: AccessRole,
): Promise<DocumentAccess | null> {
	const identity = await ctx.auth.getUserIdentity();
	if (!identity) return null;
	const userId = identity.subject;

	const doc = await ctx.db.get(documentId);
	if (!doc) return null;

	// This helper reads the identity itself rather than going through
	// `documents.requireUserId`, so it needs its own deletion guard. Both sides
	// matter: a reviewer whose account is being deleted must stop writing, and
	// nobody may append to a document whose OWNER is being deleted (the purge
	// would leave the new rows orphaned).
	await assertNotDeleting(ctx, userId);
	if (doc.userId !== userId) await assertNotDeleting(ctx, doc.userId);

	if (doc.userId === userId) {
		return { doc, role: "owner", userId, accessSince: doc._creationTime };
	}

	const share = await findShare(ctx, documentId, identity);
	if (!share) return null;
	if (share.granteeUserId === undefined && "insert" in ctx.db) {
		await (ctx as MutationCtx).db.patch(share._id, { granteeUserId: userId });
	}
	if (await usersAreBlocked(ctx, userId, doc.userId)) return null;

	const role: GranteeRole = share.role;
	if (ROLE_RANK[role] < ROLE_RANK[minRole]) return null;
	return {
		doc,
		role,
		userId,
		accessSince: share._creationTime,
		sharedHeadNodeId: share.headNodeId,
	};
}

/**
 * {@link findDocumentAccess}, or throws `"Document not found"` (the SAME message
 * as requireOwnedDocument), so existence is never leaked to non-grantees.
 */
export async function requireDocumentAccess(
	ctx: QueryCtx | MutationCtx,
	documentId: Id<"documents">,
	minRole: AccessRole,
): Promise<DocumentAccess> {
	if (!(await ctx.auth.getUserIdentity())) throw new Error("Unauthenticated");
	const access = await findDocumentAccess(ctx, documentId, minRole);
	if (!access) refuse("not_found", "Document not found");
	return access;
}

// ---------------------------------------------------------------------------
// Phase A — sharing / ACL (invite by email, see shared docs)
// ---------------------------------------------------------------------------

const granteeRoleValidator = v.union(
	v.literal("commenter"),
	v.literal("suggester"),
);

async function findSearchableDocument(
	ctx: QueryCtx,
	documentId: Id<"documents">,
	identity: UserIdentity,
	ownersComplete: boolean,
	matchesTitle: (title: string) => boolean,
): Promise<{ doc: Doc<"documents"> | null; titleMatched: boolean }> {
	const userId = identity.subject;
	const owner = await storedDocumentOwner(ctx, documentId);
	if (owner !== null) {
		if (owner === userId) {
			const title = await storedDocumentTitle(ctx, documentId);
			if (title !== null && matchesTitle(title)) {
				return { doc: null, titleMatched: true };
			}
			const doc = await ctx.db.get(documentId);
			return {
				doc: doc && doc.userId === userId ? doc : null,
				titleMatched: false,
			};
		}
		if (await findTombstone(ctx, owner)) {
			return { doc: null, titleMatched: false };
		}
		const share = await findShare(ctx, documentId, identity);
		if (!share) return { doc: null, titleMatched: false };
		if (await usersAreBlocked(ctx, userId, owner)) {
			return { doc: null, titleMatched: false };
		}
		if (ROLE_RANK[share.role] < ROLE_RANK.commenter) {
			return { doc: null, titleMatched: false };
		}
		const title = await storedDocumentTitle(ctx, documentId);
		if (title !== null && matchesTitle(title)) {
			return { doc: null, titleMatched: true };
		}
		const doc = await ctx.db.get(documentId);
		return {
			doc: doc && doc.userId === owner ? doc : null,
			titleMatched: false,
		};
	}
	if (ownersComplete) return { doc: null, titleMatched: false };
	const share = await findShare(ctx, documentId, identity);
	if (share) {
		if (await findTombstone(ctx, share.ownerUserId)) {
			return { doc: null, titleMatched: false };
		}
		if (await usersAreBlocked(ctx, userId, share.ownerUserId)) {
			return { doc: null, titleMatched: false };
		}
		if (ROLE_RANK[share.role] < ROLE_RANK.commenter) {
			return { doc: null, titleMatched: false };
		}
		const doc = await ctx.db.get(documentId);
		return {
			doc: doc && doc.userId === share.ownerUserId ? doc : null,
			titleMatched: false,
		};
	}
	const doc = await ctx.db.get(documentId);
	return {
		doc: doc && doc.userId === userId ? doc : null,
		titleMatched: false,
	};
}

export const searchOwnedDocuments = query({
	args: { text: v.string() },
	handler: async (ctx, { text }) => {
		const userId = await requireUserId(ctx);
		const words = searchWords(text);
		if (words.length === 0 || text.length > 512) {
			throw new Error("Invalid document search");
		}
		if (
			words.some(
				(word) => !HAS_ALNUM_UNICODE.test(word) || HAS_CJK_SCRIPT.test(word),
			)
		) {
			return { ids: [], complete: false };
		}
		const backfill = await ctx.db
			.query("migrationProgress")
			.withIndex("by_name", (q) => q.eq("name", SUMMARY_BACKFILL))
			.unique();
		if (!backfill?.done) {
			return { ids: [], complete: false };
		}

		const matches = documentMatcher(text);
		const ids: Id<"documents">[] = [];
		const seen = new Set<Id<"documents">>();
		const bodyQueries = new Set<string>();
		const accentedQueries = new Set<string>();
		const unindexedIds: Id<"documents">[] = [];
		const trimmed = text.trim();
		const rawTokens = trimmed.split(/\s+/).filter(Boolean);
		if (trimmed) bodyQueries.add(trimmed);
		const folded = words.join(" ");
		if (folded) {
			accentedQueries.add(folded);
			if (folded !== trimmed.toLowerCase()) bodyQueries.add(folded);
		}

		let complete = true;
		const addBodyQuery = (term: string) => {
			if (!term || bodyQueries.has(term)) return;
			if (bodyQueries.size >= MAX_SEARCH_INDEX_QUERIES) {
				complete = false;
				return;
			}
			bodyQueries.add(term);
		};
		const addAccentedQuery = (term: string) => {
			if (!term || accentedQueries.has(term)) return;
			if (accentedQueries.size >= MAX_SEARCH_INDEX_QUERIES) {
				complete = false;
				return;
			}
			accentedQueries.add(term);
		};

		const summaries = ctx.db
			.query("documentSummaries")
			.withIndex("by_user_updated", (q) => q.eq("userId", userId));
		for await (const summary of summaries) {
			if (!(await hasReadRoom(ctx, LIST_READ_RESERVE))) {
				complete = false;
				break;
			}
			const name = foldSearchText(summary.title);
			const missing = words.filter((word) => !name.includes(word));
			if (missing.length === 0) {
				seen.add(summary.documentId);
				ids.push(summary.documentId);
				continue;
			}
			if (
				summary.staleMarkdown === true ||
				summary.accentedOverflow === true ||
				summary.accentedIndexed !== true
			) {
				unindexedIds.push(summary.documentId);
			}
			if (missing.length < words.length) {
				const rawMissing = rawTokens.filter((token) => {
					const key = foldSearchText(token);
					return key.length > 0 && !name.includes(key);
				});
				const rawTerm = rawMissing.join(" ");
				const foldedTerm = missing.join(" ");
				addBodyQuery(rawTerm);
				if (foldedTerm !== rawTerm.toLowerCase()) {
					addBodyQuery(foldedTerm);
				}
				addAccentedQuery(foldedTerm);
			}
		}

		const checkDocument = async (
			doc: Doc<"documents">,
			checked: number,
		): Promise<boolean> => {
			let markdown = doc.markdown;
			if (doc.markdownHeadNodeId !== doc.currentNodeId) {
				if (checked > 1 && !(await hasReadRoom(ctx, LIST_READ_RESERVE))) {
					complete = false;
					return false;
				}
				const path = await HistoryPath.open(ctx, doc._id);
				markdown = (await path.text(doc.currentNodeId)) ?? doc.markdown;
			}
			if (matches(doc.title, markdown)) ids.push(doc._id);
			return true;
		};

		let checked = 0;
		for (const term of bodyQueries) {
			if (checked > 0 && !(await hasReadRoom(ctx, LIST_READ_RESERVE))) {
				complete = false;
				break;
			}
			const hits = ctx.db
				.query("documents")
				.withSearchIndex("search_body", (q) =>
					q.search("markdown", term).eq("userId", userId),
				);
			let queryHits = 0;
			for await (const doc of hits) {
				queryHits++;
				if (checked && !(await hasReadRoom(ctx, LIST_READ_RESERVE))) {
					complete = false;
					break;
				}
				checked++;
				if (seen.has(doc._id)) continue;
				seen.add(doc._id);
				if (!(await checkDocument(doc, checked))) break;
			}
			if (queryHits >= SEARCH_INDEX_RESULT_CAP) complete = false;
		}

		for (const term of accentedQueries) {
			if (checked > 0 && !(await hasReadRoom(ctx, LIST_READ_RESERVE))) {
				complete = false;
				break;
			}
			const hits = ctx.db
				.query("documentAccentedIndex")
				.withSearchIndex("search_accented", (q) =>
					q.search("accentedTokens", term).eq("userId", userId),
				);
			let queryHits = 0;
			for await (const hit of hits) {
				queryHits++;
				if (
					(checked > 0 || queryHits > 1) &&
					!(await hasReadRoom(ctx, LIST_READ_RESERVE))
				) {
					complete = false;
					break;
				}
				if (seen.has(hit.documentId)) continue;
				seen.add(hit.documentId);
				checked++;
				const doc = await ctx.db.get(hit.documentId);
				if (doc && doc.userId === userId) {
					if (!(await checkDocument(doc, checked))) break;
				}
			}
			if (queryHits >= SEARCH_INDEX_RESULT_CAP) complete = false;
		}

		for (const id of unindexedIds) {
			if (seen.has(id)) continue;
			if (checked && !(await hasReadRoom(ctx, LIST_READ_RESERVE))) {
				complete = false;
				break;
			}
			seen.add(id);
			checked++;
			const doc = await ctx.db.get(id);
			if (doc && doc.userId === userId) {
				if (!(await checkDocument(doc, checked))) break;
			}
		}

		return { ids, complete };
	},
});

export const searchDocuments = query({
	args: { documentIds: v.array(v.id("documents")), text: v.string() },
	handler: async (ctx, { documentIds, text }) => {
		await requireUserId(ctx);
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) throw new Error("Unauthenticated");
		if (
			documentIds.length > SEARCH_BATCH_SIZE ||
			searchWords(text).length === 0 ||
			text.length > 512
		)
			throw new Error("Invalid document search");
		const backfill = await ctx.db
			.query("migrationProgress")
			.withIndex("by_name", (q) => q.eq("name", SUMMARY_BACKFILL))
			.unique();
		const ownersComplete = Boolean(backfill?.done);
		const matches = documentMatcher(text);
		const matchesTitle = (title: string) => matches(title, "");
		const ids: Id<"documents">[] = [];
		const seen = new Set<Id<"documents">>();
		let checked = 0;
		let readableBytes = 0;
		for (const id of documentIds) {
			if (
				checked &&
				(readableBytes >= SEARCH_READ_BUDGET ||
					!(await hasReadRoom(ctx, LIST_READ_RESERVE)))
			)
				break;
			if (!seen.has(id)) {
				seen.add(id);
				const found = await findSearchableDocument(
					ctx,
					id,
					identity,
					ownersComplete,
					matchesTitle,
				);
				if (found.titleMatched) {
					ids.push(id);
				} else if (found.doc) {
					const doc = found.doc;
					let markdown = doc.markdown;
					if (doc.markdownHeadNodeId !== doc.currentNodeId) {
						if (checked) break;
						const path = await HistoryPath.open(ctx, id);
						markdown = (await path.text(doc.currentNodeId)) ?? doc.markdown;
					}
					readableBytes += utf8Length(doc.title) + utf8Length(markdown);
					if (matches(doc.title, markdown)) ids.push(id);
				}
			}
			checked++;
		}
		return { ids, checked };
	},
});

/**
 * Owner shares one document with an invited email at a given role. Owner-only.
 * The email is lowercased + trimmed; sharing with oneself or an empty email is
 * rejected. Idempotent on (documentId, granteeEmail): a repeat invite updates the
 * existing row's role rather than inserting a duplicate.
 */
export const addShare = mutation({
	args: {
		documentId: v.id("documents"),
		email: v.string(),
		role: granteeRoleValidator,
	},
	handler: async (ctx, args) => {
		const doc = await requireOwnedDocument(ctx, args.documentId);
		const identity = await ctx.auth.getUserIdentity();
		const ownerUserId = identity?.subject ?? (await requireUserId(ctx));
		const ownerEmail = (identity?.email ?? "").toLowerCase().trim();

		const email = args.email.toLowerCase().trim();
		if (!email) throw new Error("An email address is required.");
		if (email.length > MAX_EMAIL_LENGTH) {
			refuse("invalid_argument", "That email address is too long.");
		}
		if (email === ownerEmail) {
			throw new Error("You already have full access to your own document.");
		}

		// Upsert by (documentId, granteeEmail) — small N per document, scan the
		// document's shares in memory rather than add a composite index.
		const existing = await ctx.db
			.query("documentShares")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.collect();
		const match = existing.find((s) => s.granteeEmail === email);
		if (match) {
			if (match.role !== args.role) {
				await ctx.db.patch(match._id, { role: args.role });
			}
			return { shareId: match._id, updated: true };
		}

		const shareId = await ctx.db.insert("documentShares", {
			documentId: args.documentId,
			ownerUserId,
			granteeEmail: email,
			role: args.role,
			createdAt: Date.now(),
			headNodeId: doc.currentNodeId,
		});
		return { shareId, updated: false };
	},
});

/** List a document's shares. Owner-only. */
export const listShares = query({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) => {
		await requireOwnedDocument(ctx, args.documentId);
		const rows = await ctx.db
			.query("documentShares")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.collect();
		return rows.map((row) => ({
			_id: row._id,
			granteeEmail: row.granteeEmail,
			granteeUserId: row.granteeUserId,
			role: row.role,
			createdAt: row.createdAt,
		}));
	},
});

/**
 * Revoke a share. Owner-only. Deletes only the ACL row — the reviewer's existing
 * branches/comments are intentionally LEFT in place so the owner can still review
 * and accept work done before revocation (plan 010 Maintenance: a "purge on
 * revoke" would be a separate, explicit feature).
 */
export const revokeShare = mutation({
	args: { shareId: v.id("documentShares") },
	handler: async (ctx, args) => {
		const userId = await requireUserId(ctx);
		const share = await ctx.db.get(args.shareId);
		if (!share || share.ownerUserId !== userId) {
			throw new Error("Share not found");
		}
		await ctx.db.delete(args.shareId);
		return { revoked: true };
	},
});

/**
 * Documents shared WITH the caller (as a grantee). Gathers shares by resolved
 * user id AND by email (covers an invite not yet bound to a user id — queries
 * can't write, so the binding is resolved lazily on the first mutation via
 * requireDocumentAccess). Returns owner-doc metadata flagged shared + role.
 */
export const listSharedWithMe = query({
	args: {},
	handler: async (ctx) => {
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) refuse("unauthenticated", "Unauthenticated");
		const userId = identity.subject;
		const email = invitedEmail(identity);

		const byUser = ctx.db
			.query("documentShares")
			.withIndex("by_grantee_user", (q) => q.eq("granteeUserId", userId));
		const byEmail = ctx.db
			.query("documentShares")
			.withIndex("by_grantee_email", (q) => q.eq("granteeEmail", email));

		const docs: {
			_id: Id<"documents">;
			title: string;
			wordCount: number;
			updatedAt: number;
			role: GranteeRole;
			ownerUserId: string;
			shared: true;
		}[] = [];
		// De-dupe by share id (a row resolved to this user can also match by email).
		const seen = new Set<string>();
		const closedOwners = new Map<string, boolean>();
		const isClosed = async (ownerUserId: string): Promise<boolean> => {
			const known = closedOwners.get(ownerUserId);
			if (known !== undefined) return known;
			const closed =
				(await findTombstone(ctx, ownerUserId)) !== null ||
				(await usersAreBlocked(ctx, userId, ownerUserId));
			closedOwners.set(ownerUserId, closed);
			return closed;
		};
		for (const shares of email ? [byUser, byEmail] : [byUser]) {
			for await (const share of shares) {
				if (!(await hasReadRoom(ctx, LIST_READ_RESERVE))) break;
				if (seen.has(share._id)) continue;
				seen.add(share._id);
				// Don't surface the caller's own documents as "shared with me".
				if (share.ownerUserId === userId || !isOpenTo(share, userId)) continue;
				if (await isClosed(share.ownerUserId)) continue;
				const facts = await storedDocumentFacts(ctx, share.documentId);
				if (!facts) continue; // skip docs deleted since the invite
				docs.push({
					_id: share.documentId,
					title: facts.title,
					wordCount: facts.wordCount,
					updatedAt: facts.updatedAt,
					role: share.role,
					ownerUserId: share.ownerUserId,
					shared: true,
				});
			}
		}
		docs.sort((a, b) => b.updatedAt - a.updatedAt);
		return docs;
	},
});

/**
 * Whether a document the CALLER is involved with is currently shared — the gate
 * the client reads to disable AI on a shared-for-review document (plan 010
 * cross-cutting rule). Returns null when the doc isn't visible to the caller (so
 * a query for a doc you can't see never throws / leaks existence). The id comes
 * from a link, so it is any string: one that is not a document's is not visible.
 *
 * - Owner side: `shared` is true when the doc has ≥1 active documentShares row.
 * - Reviewer side: a grantee always sees `shared: true` (they opened a shared doc).
 */
export const documentShareState = query({
	args: { documentId: v.string() },
	handler: async (ctx, args) => {
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) return null;
		const userId = identity.subject;

		const documentId = ctx.db.normalizeId("documents", args.documentId);
		const doc = documentId && (await ctx.db.get(documentId));
		if (!doc) return null;

		if (doc.userId === userId) {
			const shares = await ctx.db
				.query("documentShares")
				.withIndex("by_document", (q) => q.eq("documentId", doc._id))
				.collect();
			const visibleShares: typeof shares = [];
			for (const share of shares) {
				if (
					share.granteeUserId &&
					(await usersAreBlocked(ctx, userId, share.granteeUserId))
				) {
					continue;
				}
				visibleShares.push(share);
			}
			return {
				role: "owner" as const,
				shareCount: visibleShares.length,
				shared: visibleShares.length > 0,
			};
		}

		const share = await findShare(ctx, doc._id, identity);
		if (!share || (await usersAreBlocked(ctx, userId, share.ownerUserId))) {
			return null;
		}
		return { role: share.role, shareCount: 1, shared: true };
	},
});

function findOpenBranch(
	ctx: QueryCtx | MutationCtx,
	documentId: Id<"documents">,
	reviewerUserId: string,
): Promise<Doc<"reviewBranches"> | null> {
	return ctx.db
		.query("reviewBranches")
		.withIndex("by_document_reviewer", (q) =>
			q.eq("documentId", documentId).eq("reviewerUserId", reviewerUserId),
		)
		.filter((q) => q.eq(q.field("status"), "open"))
		.first();
}

/** Also the answer to a taken node id, so no message says that one exists. */
function refuseUnknownParent(): never {
	refuse("unknown_node", "Parent node not found");
}

const REVIEW_FULL_MESSAGE =
	"You have reached the limit of suggestions that can wait on one draft. Ask its owner to accept or reject them, then try again.";

/** How much an open branch holds. Counted once for a row without totals. */
async function heldBy(
	branch: Doc<"reviewBranches">,
	path: HistoryPath,
): Promise<{ nodes: number; bytes: number }> {
	if (branch.nodeCount !== undefined && branch.byteCount !== undefined) {
		return { nodes: branch.nodeCount, bytes: branch.byteCount };
	}
	const held = { nodes: 0, bytes: 0 };
	try {
		for await (const node of path.up(branch.headNodeId)) {
			if (!isReviewNode(node)) break;
			if (node.branchId && node.branchId !== branch._id) break;
			held.nodes += 1;
			held.bytes += getDocumentSize(node);
		}
	} catch (error) {
		if (!(error instanceof HistoryTooLongError)) throw error;
		refuse("review_full", REVIEW_FULL_MESSAGE);
	}
	return held;
}

/** The fork of a suggestion written on `parent`: see {@link forkNodeId}. */
async function forkUnder(
	ctx: MutationCtx,
	parent: Doc<"docNodes">,
	path: HistoryPath,
	ownOrigin: string,
	wasOwnerText: (nodeId: string) => Promise<boolean>,
): Promise<string | null> {
	if (parent.origin !== ownOrigin || (await wasOwnerText(parent.nodeId))) {
		return parent.nodeId;
	}
	const branch = parent.branchId && (await ctx.db.get(parent.branchId));
	const isInBranch =
		branch?.status === "open" || branch?.headNodeId === parent.nodeId;
	if (isInBranch && branch?.forkNodeId) {
		return branch.forkNodeId;
	}
	try {
		return await walkToFork(
			parent.nodeId,
			path,
			(node) => node.origin === ownOrigin,
		);
	} catch (error) {
		if (!(error instanceof HistoryTooLongError)) throw error;
		throw new HistoryTooLongError(
			"Recto can't add more suggestions from this page. Copy your text, then reload the page to go on.",
		);
	}
}

/**
 * Reviewer suggestion append. APPEND-ONLY, access-gated at "suggester".
 * Inserts an immutable docNode (origin `review:<reviewerUserId>`) and
 * opens-or-advances the caller's own open reviewBranches row; any other
 * `branchId` is ignored. Re-sending a node the caller already appended returns
 * the first answer and changes nothing. Refuses once the open branch holds
 * {@link MAX_BRANCH_NODES} or {@link MAX_BRANCH_BYTES}; only the owner can close
 * it, by accepting or rejecting. NEVER patches the documents row — this
 * is the isolation boundary that keeps the owner's markdown / currentNodeId
 * untouched (plan 010).
 */
export const reviewerAppend = mutation({
	args: {
		documentId: v.id("documents"),
		branchId: v.optional(v.id("reviewBranches")),
		nodeId: v.string(),
		parentNodeId: v.string(),
		patch: v.string(),
		snapshot: v.optional(v.string()),
		selection: selectionValidator,
		createdAt: v.number(),
	},
	handler: async (ctx, args) => {
		const { doc, userId, accessSince, sharedHeadNodeId } =
			await requireDocumentAccess(ctx, args.documentId, "suggester");
		requireId(args.nodeId, "nodeId");

		const ownOrigin = `review:${userId}`;
		const ownOpenBranch = () => findOpenBranch(ctx, args.documentId, userId);

		const existing = await ctx.db
			.query("docNodes")
			.withIndex("by_document_node", (q) =>
				q.eq("documentId", args.documentId).eq("nodeId", args.nodeId),
			)
			.unique();
		if (existing) {
			if (existing.origin !== ownOrigin) refuseUnknownParent();
			const branchId = existing.branchId ?? (await ownOpenBranch())?._id;
			if (!branchId) throw new Error("Branch not found");
			return { nodeId: args.nodeId, branchId };
		}

		// A suggester writes client-supplied node data into the OWNER's docNodes
		// table — validate it before it can corrupt the owner's tree or DoS the
		// owner's review surface on materialize (security hardening).

		// (a) parentNodeId must reference an existing node IN THIS document that is
		// the owner's or the caller's own, or text the document showed the caller.
		const parent = await ctx.db
			.query("docNodes")
			.withIndex("by_document_node", (q) =>
				q.eq("documentId", args.documentId).eq("nodeId", args.parentNodeId),
			)
			.unique();
		if (!parent) refuseUnknownParent();
		const path = await HistoryPath.open(ctx, args.documentId);
		path.add(parent);
		const wasOwnerText = (nodeId: string) =>
			wasOwnerTextSince(accessSince, nodeId, doc.currentNodeId, path);
		if (
			isReviewNode(parent) &&
			parent.origin !== ownOrigin &&
			parent.nodeId !== sharedHeadNodeId &&
			!(await wasOwnerText(parent.nodeId))
		) {
			refuseUnknownParent();
		}

		// (b) Bound patch + snapshot length (same cap as documents.updateMarkdown).
		if (utf8Length(args.patch) > MAX_MARKDOWN_LENGTH) {
			refuse("too_large", MARKDOWN_TOO_LARGE_MESSAGE);
		}
		if (
			args.snapshot !== undefined &&
			utf8Length(args.snapshot) > MAX_MARKDOWN_LENGTH
		) {
			refuse("too_large", MARKDOWN_TOO_LARGE_MESSAGE);
		}

		// (c) Patch must be parse-safe, within the parent's materialized markdown
		// bounds, and leave well-formed text: the Mac refuses a node that does not.
		const parentMarkdown = await path.text(parent.nodeId);
		if (parentMarkdown === null) throw new Error("Missing ancestor");
		requirePatch(args.patch);
		const nodeText = applyPatch(parentMarkdown, args.patch);
		if (!nodeText.isWellFormed() || args.snapshot?.isWellFormed() === false) {
			throw new Error("Malformed patch");
		}

		const now = Date.now();
		const named = args.branchId ? await ctx.db.get(args.branchId) : null;
		const branch =
			named?.documentId === args.documentId &&
			named.reviewerUserId === userId &&
			named.status === "open"
				? named
				: await ownOpenBranch();
		const held = branch ? await heldBy(branch, path) : { nodes: 0, bytes: 0 };
		const forkNodeId =
			(await forkUnder(ctx, parent, path, ownOrigin, wasOwnerText)) ??
			undefined;

		const node: NewDocNode = {
			documentId: args.documentId,
			nodeId: args.nodeId,
			parentNodeId: args.parentNodeId,
			patch: args.patch,
			snapshot: args.snapshot,
			selection: args.selection,
			origin: ownOrigin,
			// Indexed attribution, alongside the `review:<userId>` origin string
			// the review surface already reads. Account deletion has to find one
			// reviewer's suggestion nodes across every document they ever
			// suggested on, and a prefix match is not an index (ADR-21).
			authorUserId: userId,
			createdAt: now,
		};
		assertDocNodeFits(node);
		const nodeCount = held.nodes + 1;
		const byteCount = held.bytes + getDocumentSize(node);
		if (nodeCount > MAX_BRANCH_NODES || byteCount > MAX_BRANCH_BYTES) {
			refuse("review_full", REVIEW_FULL_MESSAGE);
		}

		const advanced = {
			headNodeId: args.nodeId,
			forkNodeId,
			nodeCount,
			byteCount,
			updatedAt: now,
			...(parent.nodeId === doc.currentNodeId && {
				shownNodeId: parent.nodeId,
			}),
		};
		const branchId = branch
			? branch._id
			: await ctx.db.insert("reviewBranches", {
					...advanced,
					documentId: args.documentId,
					reviewerUserId: userId,
					baseNodeId: doc.currentNodeId,
					status: "open",
					createdAt: now,
				});
		if (branch) await ctx.db.patch(branch._id, advanced);
		const nodeRowId = await ctx.db.insert("docNodes", { ...node, branchId });
		await indexNode(ctx, doc.userId, nodeRowId, args, nodeText);

		return { nodeId: args.nodeId, branchId };
	},
});

/**
 * Owner-callable AI suggestion branch (plan 011, Phase B). The OWNER runs the AI
 * reviewer on their OWN un-shared document; the AI's surviving `quote→replacement`
 * edits have already been merged client-side (lib/ai/review-apply.ts) into the
 * full `branchMarkdown`. This creates/replaces the AI review branch:
 *
 *   - Append ONE immutable docNode parented at the document's CURRENT node, with a
 *     patch current→`branchMarkdown` + `snapshot: branchMarkdown` (one-hop
 *     materialization, mirroring versions.restore / acceptBranch's additive shape)
 *     and origin `ai:review:<model>`.
 *   - Upsert a `reviewBranches` row with `reviewerUserId = AI_REVIEWER_AUTHOR_ID`,
 *     `baseNodeId = current`, `headNodeId = new node`, `status:"open"`.
 *
 * ISOLATION INVARIANT (same as reviewerAppend): it NEVER patches the
 * `documents` row — the owner's live markdown / currentNodeId only change on
 * Accept (acceptBranch). One AI branch per document for v1: any prior OPEN AI
 * branch is marked "rejected" before the new one opens (keeps the surface to a
 * single, latest AI suggestion set; old nodes are pruned by retention).
 *
 * Authorized via `requireOwnedDocument` — NOT the suggester-gated reviewerAppend.
 * The caller is the authenticated owner; the *attributed* branch reviewer is the
 * synthetic AI id (there is no Clerk user for the AI).
 */
export const aiSuggestBranch = mutation({
	args: {
		documentId: v.id("documents"),
		/** The full AI-edited markdown that becomes the branch head. */
		branchMarkdown: v.string(),
	},
	handler: async (ctx, args) => {
		const doc = await requireOwnedDocument(ctx, args.documentId);

		// Bound the AI branch head like documents.updateMarkdown — it is written to
		// docNodes.snapshot and guards the same Convex ~1 MiB per-value ceiling.
		if (utf8Length(args.branchMarkdown) > MAX_MARKDOWN_LENGTH) {
			throw new Error(MARKDOWN_TOO_LARGE_MESSAGE);
		}

		const path = await HistoryPath.open(ctx, args.documentId);
		const currentMarkdown = await path.text(doc.currentNodeId);
		if (currentMarkdown === null) throw new Error("Missing ancestor");

		const now = Date.now();
		const newNodeId = crypto.randomUUID();
		const patch = JSON.stringify({
			from: 0,
			to: currentMarkdown.length,
			insert: args.branchMarkdown,
		});
		const node: NewDocNode = {
			documentId: args.documentId,
			nodeId: newNodeId,
			parentNodeId: doc.currentNodeId,
			patch,
			snapshot: args.branchMarkdown,
			selection: null,
			origin: `${AI_REVIEW_ORIGIN_PREFIX}${AI_REVIEW_MODEL}`,
			createdAt: now,
		};
		assertDocNodeFits(node);

		// One AI branch per document for v1 — close any prior OPEN AI branch so the
		// review surface shows only the latest AI suggestion set.
		const priorOpen = await ctx.db
			.query("reviewBranches")
			.withIndex("by_document_reviewer", (q) =>
				q
					.eq("documentId", args.documentId)
					.eq("reviewerUserId", AI_REVIEWER_AUTHOR_ID),
			)
			.filter((q) => q.eq(q.field("status"), "open"))
			.collect();
		for (const branch of priorOpen) {
			await ctx.db.patch(branch._id, { status: "rejected", updatedAt: now });
		}

		// Append the AI branch head off the owner's CURRENT node — append-only, never
		// touches the documents row (the isolation boundary).
		const nodeRowId = await ctx.db.insert("docNodes", node);
		await syncBlobReferences(ctx, doc.userId, "node", nodeRowId, [
			patch,
			args.branchMarkdown,
		]);

		const branchId = await ctx.db.insert("reviewBranches", {
			documentId: args.documentId,
			reviewerUserId: AI_REVIEWER_AUTHOR_ID,
			baseNodeId: doc.currentNodeId,
			headNodeId: newNodeId,
			nodeCount: 1,
			status: "open",
			createdAt: now,
			updatedAt: now,
		});

		return { branchId, nodeId: newNodeId };
	},
});

const aiCommentValidator = v.object({
	anchor: v.object({
		quote: v.string(),
		prefix: v.string(),
		suffix: v.string(),
		offsetHint: v.number(),
	}),
	body: v.string(),
});

/** Atomically materialize one provider review against the exact reserved head. */
export const applyAiReview = internalMutation({
	args: {
		runId: v.id("aiRuns"),
		userId: v.string(),
		documentId: v.id("documents"),
		sourceNodeId: v.string(),
		sourceText: v.string(),
		comments: v.array(aiCommentValidator),
		commentsTotal: v.number(),
		branchMarkdown: v.optional(v.string()),
		editsApplied: v.number(),
		editsTotal: v.number(),
		langsmithRunId: v.optional(v.string()),
	},
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);
		if (
			!run ||
			run.userId !== args.userId ||
			run.kind !== "review" ||
			run.documentId !== args.documentId ||
			run.sourceNodeId !== args.sourceNodeId ||
			run.sourceMarkdown !== args.sourceText
		) {
			aiError("request_conflict", "The AI review request does not match.");
		}
		if (run.status === "succeeded" && run.output) {
			const parsed = aiReviewSummarySchema.safeParse(JSON.parse(run.output));
			if (!parsed.success) {
				aiError(
					"request_outcome_unknown",
					"The stored AI review is unreadable.",
				);
			}
			const branchId = parsed.data.branchId
				? await ctx.db.normalizeId("reviewBranches", parsed.data.branchId)
				: null;
			return { ...parsed.data, branchId, applicable: run.applicable === true };
		}
		if (run.status !== "provider_started" || !run.keySource) {
			aiError("request_conflict", "The AI review request is not active.");
		}
		const usage = await ctx.db
			.query("aiUsage")
			.withIndex("by_run", (q) => q.eq("runId", run._id))
			.first();
		if (!usage) {
			aiError(
				"request_outcome_unknown",
				"The AI review usage has not settled.",
			);
		}
		const [doc, deletion, share, consent, sourceNode, tombstone] =
			await Promise.all([
				ctx.db.get(args.documentId),
				ctx.db
					.query("aiDocumentDeletions")
					.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
					.unique(),
				ctx.db
					.query("documentShares")
					.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
					.first(),
				ctx.db
					.query("aiConsents")
					.withIndex("by_user", (q) => q.eq("userId", args.userId))
					.unique(),
				ctx.db
					.query("docNodes")
					.withIndex("by_document_node", (q) =>
						q.eq("documentId", args.documentId).eq("nodeId", args.sourceNodeId),
					)
					.unique(),
				findTombstone(ctx, args.userId),
			]);
		const consentMatches =
			consent?.version === AI_CONSENT_VERSION &&
			(run.consentAcceptedAt !== undefined
				? consent.acceptedAt === run.consentAcceptedAt
				: consent.acceptedAt <= (run.providerStartedAt ?? run.createdAt));
		let refusalCode: string | null = tombstone
			? "account_deletion_in_progress"
			: deletion || !doc || doc.userId !== args.userId
				? "document_not_found"
				: share
					? "document_shared"
					: !consentMatches
						? "ai_consent_required"
						: doc.currentNodeId !== args.sourceNodeId ||
								doc.markdown !== args.sourceText ||
								sourceNode === null
							? "document_changed"
							: null;
		if (run.acknowledgedAt !== undefined) refusalCode ??= "request_conflict";
		const now = Date.now();
		const commentRows = args.comments.flatMap((comment) => {
			const body = comment.body.trim();
			return body
				? [
						{
							documentId: args.documentId,
							authorUserId: AI_REVIEWER_AUTHOR_ID,
							authorName: `AI · ${aiModelLabel(AI_REVIEW_MODEL)}`,
							anchor: comment.anchor,
							body,
							resolved: false,
							createdAt: now,
						},
					]
				: [];
		});
		let node: NewDocNode | null = null;
		if (
			args.branchMarkdown !== undefined &&
			args.branchMarkdown !== args.sourceText
		) {
			const patch = JSON.stringify({
				from: 0,
				to: args.sourceText.length,
				insert: args.branchMarkdown,
			});
			node = {
				documentId: args.documentId,
				nodeId: crypto.randomUUID(),
				parentNodeId: args.sourceNodeId,
				patch,
				snapshot: args.branchMarkdown,
				selection: null,
				origin: `${AI_REVIEW_ORIGIN_PREFIX}${AI_REVIEW_MODEL}`,
				createdAt: now,
			};
			if (
				utf8Length(args.branchMarkdown) > MAX_MARKDOWN_LENGTH ||
				getDocumentSize(node) > MAX_CONVEX_DOCUMENT_BYTES
			) {
				refusalCode = "output_too_large";
			}
		}
		let priorOpen: Doc<"reviewBranches">[] = [];
		if (node && !refusalCode) {
			priorOpen = await ctx.db
				.query("reviewBranches")
				.withIndex("by_document_reviewer", (q) =>
					q
						.eq("documentId", args.documentId)
						.eq("reviewerUserId", AI_REVIEWER_AUTHOR_ID),
				)
				.filter((q) => q.eq(q.field("status"), "open"))
				.take(101);
			if (priorOpen.length > 100) refusalCode = "too_many_review_branches";
		}
		const finalize = async (
			commentsPlaced: number,
			branchId: Id<"reviewBranches"> | null,
			applicable: boolean,
		) => {
			const summary = {
				commentsPlaced,
				commentsTotal: args.commentsTotal,
				commentsDropped: args.commentsTotal - commentsPlaced,
				editsPlaced: branchId ? args.editsApplied : 0,
				editsTotal: args.editsTotal,
				editsDropped: args.editsTotal - (branchId ? args.editsApplied : 0),
				branchId,
			};
			await ctx.db.patch(run._id, {
				status: "succeeded",
				output: JSON.stringify(summary),
				applicable,
				errorCode: refusalCode ?? undefined,
				langsmithRunId: args.langsmithRunId,
				completedAt: now,
				updatedAt: now,
			});
			if (!applicable) {
				const active = await ctx.db
					.query("aiActiveRuns")
					.withIndex("by_user_document_kind_source", (q) =>
						q
							.eq("userId", run.userId)
							.eq("documentId", run.documentId)
							.eq("kind", "review")
							.eq("sourceNodeId", run.sourceNodeId),
					)
					.unique();
				if (active?.runId === run._id) await ctx.db.delete(active._id);
			}
			return { ...summary, applicable };
		};
		if (refusalCode || !doc) return await finalize(0, null, false);
		const room = commentRows.length
			? await CommentRoom.open(ctx, {
					documentId: args.documentId,
					authorUserId: AI_REVIEWER_AUTHOR_ID,
					ownSideUserIds: [doc.userId, AI_REVIEWER_AUTHOR_ID],
				})
			: null;
		let commentsPlaced = 0;
		for (const row of commentRows) {
			if (commentSizeProblem(row) || !room?.take(row)) continue;
			await ctx.db.insert("comments", row);
			commentsPlaced += 1;
		}
		let branchId: Id<"reviewBranches"> | null = null;
		if (node) {
			for (const branch of priorOpen) {
				await ctx.db.patch(branch._id, { status: "rejected", updatedAt: now });
			}
			const nodeRowId = await ctx.db.insert("docNodes", node);
			await syncBlobReferences(ctx, doc.userId, "node", nodeRowId, [
				node.patch,
				node.snapshot ?? "",
			]);
			branchId = await ctx.db.insert("reviewBranches", {
				documentId: args.documentId,
				reviewerUserId: AI_REVIEWER_AUTHOR_ID,
				baseNodeId: args.sourceNodeId,
				headNodeId: node.nodeId,
				nodeCount: 1,
				status: "open",
				createdAt: now,
				updatedAt: now,
			});
		}
		return await finalize(commentsPlaced, branchId, true);
	},
});

type ReviewRefusalCode =
	| "review_changed"
	| "review_closed"
	| "review_conflict"
	| "review_history_missing"
	| "review_history_too_long"
	| "review_too_many_changes"
	| "review_validation_required";

function refuseReview(code: ReviewRefusalCode, message: string): never {
	throw new ConvexError({ code, message });
}

async function requireBranch(
	ctx: QueryCtx | MutationCtx,
	args: { documentId: Id<"documents">; branchId: Id<"reviewBranches"> },
): Promise<Doc<"reviewBranches">> {
	const branch = await ctx.db.get(args.branchId);
	if (!branch || branch.documentId !== args.documentId) {
		throw new Error("Branch not found");
	}
	return branch;
}

function requireOpenBranch(branch: Doc<"reviewBranches">): void {
	if (branch.status === "open") return;
	refuseReview(
		"review_closed",
		`These suggestions were already ${branch.status}. Nothing was changed.`,
	);
}

function isReviewNode(node: Doc<"docNodes">): boolean {
	return isSuggestionOrigin(node.origin);
}

/** The nearest version above `nodeId` that is not one of the `suggestions`. */
async function walkToFork(
	nodeId: string,
	path: HistoryPath,
	suggestions: (node: Doc<"docNodes">) => boolean,
): Promise<string | null> {
	for await (const node of path.up(nodeId)) {
		if (node.nodeId !== nodeId && !suggestions(node)) return node.nodeId;
		if (node.parentNodeId === null) return node.nodeId;
	}
	return null;
}

/** The owner's version that a branch was written on, or null when it is gone. */
async function forkNodeId(
	branch: Doc<"reviewBranches">,
	path: HistoryPath,
): Promise<string | null> {
	if (branch.forkNodeId === undefined) {
		return await walkToFork(branch.headNodeId, path, isReviewNode);
	}
	return (await path.node(branch.forkNodeId))?.nodeId ?? null;
}

type OwnerText = {
	atHead: string;
	markdown: string;
};

type LoadedMerge = {
	path: HistoryPath;
	owner: OwnerText;
	merge: BranchMerge;
};

/** Null when history is missing. Throws {@link HistoryTooLongError}. */
async function loadMerge(
	ctx: QueryCtx | MutationCtx,
	doc: Doc<"documents">,
	branch: Doc<"reviewBranches">,
): Promise<LoadedMerge | null> {
	const path = await HistoryPath.open(ctx, doc._id);
	const fork = await forkNodeId(branch, path);
	if (fork === null) return null;
	const atHead = await path.text(doc.currentNodeId);
	const base = await path.text(fork);
	const suggested = await path.text(branch.headNodeId);
	if (atHead === null || base === null || suggested === null) return null;
	const draftAhead = doc.markdownHeadNodeId === doc.currentNodeId;
	const owner = { atHead, markdown: draftAhead ? doc.markdown : atHead };
	return {
		path,
		owner,
		merge: mergeBranch(base, owner.markdown, suggested),
	};
}

async function requireMerge(
	ctx: QueryCtx | MutationCtx,
	doc: Doc<"documents">,
	branch: Doc<"reviewBranches">,
): Promise<LoadedMerge> {
	const loaded = await loadMerge(ctx, doc, branch).catch((error) => {
		if (!(error instanceof HistoryTooLongError)) throw error;
		refuseReview(
			"review_history_too_long",
			"The draft has changed too many times since these suggestions were written, so they can't be merged. Nothing was changed. Reject them and ask for a new review.",
		);
	});
	if (loaded) return loaded;
	refuseReview(
		"review_history_missing",
		"The version these suggestions were written on is missing from this draft's history, so they can't be merged safely. Reject them and ask for a new review.",
	);
}

const reviewedValidator = v.object({
	branchHeadNodeId: v.string(),
	headNodeId: v.string(),
	updatedAt: v.number(),
});
type Reviewed = Infer<typeof reviewedValidator>;

function reviewedNow(
	doc: Doc<"documents">,
	branch: Doc<"reviewBranches">,
): Reviewed {
	return {
		branchHeadNodeId: branch.headNodeId,
		headNodeId: doc.currentNodeId,
		updatedAt: doc.updatedAt,
	};
}

function requireReviewed(
	reviewed: Reviewed | undefined,
	doc: Doc<"documents">,
	branch: Doc<"reviewBranches">,
): void {
	if (!reviewed) return;
	const now = reviewedNow(doc, branch);
	if (
		reviewed.branchHeadNodeId === now.branchHeadNodeId &&
		reviewed.headNodeId === now.headNodeId &&
		reviewed.updatedAt === now.updatedAt
	) {
		return;
	}
	refuseReview(
		"review_changed",
		"The draft or the suggestions changed after you opened this review. Nothing was changed. Check the updated changes and accept again.",
	);
}

async function appendOwnerNode(
	ctx: MutationCtx,
	doc: Doc<"documents">,
	fields: Pick<
		NewDocNode,
		"nodeId" | "parentNodeId" | "origin" | "createdAt" | "offHead"
	> & {
		before: string;
		after: string;
		writing?: string;
	},
): Promise<Doc<"docNodes">> {
	const { before, after, ...rest } = fields;
	const slim: NewDocNode = {
		...rest,
		documentId: doc._id,
		patch: encodePatch(computePatch(before, after)),
		selection: null,
	};
	const full: NewDocNode = { ...slim, snapshot: after };
	const node = getDocumentSize(full) > MAX_CONVEX_DOCUMENT_BYTES ? slim : full;
	assertDocNodeFits(node);
	const rowId = await ctx.db.insert("docNodes", node);
	await indexNode(ctx, doc.userId, rowId, node, after);
	const row = await ctx.db.get(rowId);
	if (!row) throw new Error("Node not found");
	return row;
}

async function carriedWriting(
	parentNodeId: string,
	path: HistoryPath,
	before: string,
	after: string,
): Promise<string | undefined> {
	const nodes = await writingNodes(parentNodeId, path).catch((error) => {
		if (!(error instanceof HistoryTooLongError)) throw error;
		refuseReview(
			"review_history_too_long",
			"Recto can't carry this draft's left-out text and other wordings into the merged text, because they were last changed too long ago. Nothing was changed. Leave any passage out, or put one back, then accept again.",
		);
	});
	if (!nodes) return;
	let state = materializeWriting(parentNodeId, nodes);
	if (state.alternatives.length === 0 && state.ghosts.length === 0) return;
	let markdown = before;
	for (const edit of textEdits(before, after).reverse()) {
		markdown =
			markdown.slice(0, edit.from) + edit.insert + markdown.slice(edit.to);
		state = mapWritingState(state, edit, markdown);
	}
	const writing = JSON.stringify(state);
	requireWritingFits(writing);
	return writing;
}

/** The nodes that decide the writing state at `nodeId`, or null for none. */
async function writingNodes(
	nodeId: string,
	path: HistoryPath,
): Promise<Map<string, Doc<"docNodes">> | null> {
	if (!(await path.hasWriting())) return null;
	const nodes = new Map<string, Doc<"docNodes">>();
	let explicit: Doc<"docNodes"> | undefined;
	for await (const node of path.up(nodeId)) {
		nodes.set(node.nodeId, node);
		if (!node.writing) continue;
		explicit = node;
		break;
	}
	if (!explicit?.writing || !decodeWritingState(explicit.writing)) return null;
	for await (const node of path.up(explicit.nodeId)) {
		nodes.set(node.nodeId, node);
		if (node.snapshot !== undefined) break;
	}
	return nodes;
}

async function applyAccepted(
	ctx: MutationCtx,
	doc: Doc<"documents">,
	branch: Doc<"reviewBranches">,
	{ path, owner }: LoadedMerge,
	markdown: string,
): Promise<{ newNodeId: string | null; markdown: string }> {
	requireDocumentTextFits(markdown, doc.overflowMarkdown);
	const now = Date.now();
	await ctx.db.patch(branch._id, { status: "accepted", updatedAt: now });
	if (markdown === owner.markdown) return { newNodeId: null, markdown };

	let parentNodeId = doc.currentNodeId;
	if (owner.markdown !== owner.atHead) {
		const draft = await appendOwnerNode(ctx, doc, {
			nodeId: crypto.randomUUID(),
			parentNodeId,
			origin: "autosave",
			createdAt: now,
			offHead: true,
			before: owner.atHead,
			after: owner.markdown,
			writing: await carriedWriting(
				parentNodeId,
				path,
				owner.atHead,
				owner.markdown,
			),
		});
		parentNodeId = draft.nodeId;
		path.add(draft);
	}
	const newNodeId = crypto.randomUUID();
	await appendOwnerNode(ctx, doc, {
		nodeId: newNodeId,
		parentNodeId,
		origin: ACCEPTED_ORIGIN,
		createdAt: now,
		before: owner.markdown,
		after: markdown,
		writing: await carriedWriting(parentNodeId, path, owner.markdown, markdown),
	});

	await ctx.db.patch(doc._id, {
		currentNodeId: newNodeId,
		markdown,
		wordCount: roughWordCount(markdown),
		updatedAt: nextDocumentUpdatedAt(doc.updatedAt),
		// A pointer move: bump the revision so a client holding the pre-accept
		// revision cannot pass the CAS and overwrite the accepted head, and
		// stamp the body as the materialization of the new head.
		pointerRevision: (doc.pointerRevision ?? 0) + 1,
		markdownHeadNodeId: newNodeId,
	});
	await syncBlobReferences(ctx, doc.userId, "document", doc._id, [
		markdown,
		doc.overflowMarkdown ?? "",
	]);
	return { newNodeId, markdown };
}

/**
 * Owner-only. The owner's current text and the result of merging the branch into
 * it (ADR-40), so the diff on screen is what accepting writes.
 *
 * `branchMarkdown` is the MERGED text, not the reviewer's copy: released Mac
 * builds diff these two strings themselves and send back hunk indices of
 * `diffRuns(currentMarkdown, branchMarkdown)`. `conflictHunks` lists, per
 * granularity, the hunks that would replace the owner's own edits. `word` is null
 * when there are too many changes to review word by word: {@link acceptHunks}
 * refuses that view and the client shows lines. `hasConflicts` says whether
 * {@link acceptBranch} refuses. `mergeable` is false when the history the merge
 * needs is gone, or `isTooLong` to read; both texts are then the owner's and
 * accepting refuses.
 * `reviewed` goes back with either accept.
 */
export const getBranchDiff = query({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
	},
	handler: async (ctx, args) => {
		const doc = await requireOwnedDocument(ctx, args.documentId);
		const branch = await requireBranch(ctx, args);
		const reviewed = reviewedNow(doc, branch);
		let isTooLong = false;
		const loaded = await loadMerge(ctx, doc, branch).catch((error) => {
			if (!(error instanceof HistoryTooLongError)) throw error;
			isTooLong = true;
			return null;
		});
		if (!loaded) {
			return {
				branchMarkdown: doc.markdown,
				currentMarkdown: doc.markdown,
				conflictHunks: { word: [], line: [] },
				hasConflicts: false,
				mergeable: false,
				isTooLong,
				reviewed,
			};
		}
		const { owner, merge } = loaded;
		const conflictsIn = (granularity: "word" | "line"): number[] | null =>
			reviewHunks(owner.markdown, merge, granularity)?.conflicts ?? null;
		return {
			branchMarkdown: merge.markdown,
			currentMarkdown: owner.markdown,
			conflictHunks: { word: conflictsIn("word"), line: conflictsIn("line") },
			hasConflicts: merge.conflicts.length > 0,
			mergeable: true,
			isTooLong,
			reviewed,
		};
	},
});

const AI_ACCEPT_UPDATE_MESSAGE =
	"Update Recto or open this review on the web to accept suggested edits.";

async function computeBranchAccept(
	ctx: QueryCtx | MutationCtx,
	args: {
		documentId: Id<"documents">;
		branchId: Id<"reviewBranches">;
		reviewed?: Reviewed;
	},
) {
	const doc = await requireOwnedDocument(ctx, args.documentId);
	const branch = await requireBranch(ctx, args);
	requireOpenBranch(branch);
	requireReviewed(args.reviewed, doc, branch);
	const loaded = await requireMerge(ctx, doc, branch);
	if (loaded.merge.conflicts.length > 0) {
		refuseReview(
			"review_conflict",
			"Some suggestions change text you also edited. Nothing was changed. Review each change and accept the ones you want.",
		);
	}
	return { doc, branch, loaded, merged: loaded.merge.markdown };
}

const diffGranularityValidator = v.union(v.literal("word"), v.literal("line"));

async function computeHunksAccept(
	ctx: QueryCtx | MutationCtx,
	args: {
		documentId: Id<"documents">;
		branchId: Id<"reviewBranches">;
		granularity: "word" | "line";
		acceptedHunks: number[];
		acceptedConflicts?: number[];
		reviewed?: Reviewed;
	},
) {
	const doc = await requireOwnedDocument(ctx, args.documentId);
	const branch = await requireBranch(ctx, args);
	requireOpenBranch(branch);
	requireReviewed(args.reviewed, doc, branch);
	const loaded = await requireMerge(ctx, doc, branch);
	const { owner, merge } = loaded;

	const review = reviewHunks(owner.markdown, merge, args.granularity);
	if (!review) {
		refuseReview(
			"review_too_many_changes",
			"There are too many changes to review word by word. Nothing was changed. Switch to the line diff and choose the changes there.",
		);
	}
	const { runs, conflicts } = review;
	const hunkCount = groupHunks(runs).length;
	for (const idx of args.acceptedHunks) {
		if (!Number.isInteger(idx) || idx < 0 || idx >= hunkCount) {
			refuseReview(
				"review_changed",
				"Stale hunk selection — reopen the diff and try again.",
			);
		}
	}

	const accepted = new Set(args.acceptedHunks);
	const chosen = new Set(args.acceptedConflicts);
	const unchosen = conflicts.filter(
		(index) => accepted.has(index) && !chosen.has(index),
	);
	if (unchosen.length > 0) {
		const numbers = unchosen.map((index) => index + 1).join(", ");
		refuseReview(
			"review_conflict",
			`Nothing was changed. These changes replace text you also edited: ${numbers}. Leave them out, or choose the reviewer's version of each.`,
		);
	}

	return {
		doc,
		branch,
		loaded,
		merged: applyAcceptedHunks(runs, accepted),
		acceptedCount: accepted.size,
		hunkCount,
	};
}

/**
 * Owner-only ACCEPT of a whole branch: a three-way merge (ADR-40) of what the
 * reviewer changed onto the owner's current text, appended as a node on the
 * owner's tip. Refuses while any change conflicts with the owner's own edits;
 * those are chosen one by one through {@link acceptHunks}. `newNodeId` is null
 * when the owner's text already had every change.
 */
export const acceptBranch = mutation({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
		reviewed: v.optional(reviewedValidator),
	},
	handler: async (ctx, args) => {
		const { doc, branch, loaded, merged } = await computeBranchAccept(
			ctx,
			args,
		);
		if (
			branch.reviewerUserId === AI_REVIEWER_AUTHOR_ID &&
			merged !== loaded.owner.markdown
		) {
			refuseReview("review_validation_required", AI_ACCEPT_UPDATE_MESSAGE);
		}
		return await applyAccepted(ctx, doc, branch, loaded, merged);
	},
});

/**
 * Owner-only PARTIAL ACCEPT: write only the chosen hunks of the diff between the
 * owner's current text and the merged text, the same two strings and so the same
 * hunk indices as {@link getBranchDiff}. Every other hunk keeps the owner's text.
 *
 * SERVER-AUTHORITATIVE: the client sends hunk INDICES and the granularity it
 * displayed, never markdown, so it cannot splice arbitrary content.
 *
 * A conflicting hunk replaces words the owner wrote, so its index must also be in
 * `acceptedConflicts`. A client that does not know about conflicts never sends
 * that, and is refused instead of overwriting the owner's edit.
 *
 * A partial accept RESOLVES the whole branch: the other hunks are discarded and
 * the branch is marked `accepted`. An empty `acceptedHunks` writes no text and
 * still resolves it.
 */
export const acceptHunks = mutation({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
		granularity: diffGranularityValidator,
		/** Stable hunk indices to accept (see history.groupHunks). */
		acceptedHunks: v.array(v.number()),
		acceptedConflicts: v.optional(v.array(v.number())),
		reviewed: v.optional(reviewedValidator),
	},
	handler: async (ctx, args) => {
		const { doc, branch, loaded, merged, acceptedCount, hunkCount } =
			await computeHunksAccept(ctx, args);
		if (
			branch.reviewerUserId === AI_REVIEWER_AUTHOR_ID &&
			acceptedCount > 0 &&
			merged !== loaded.owner.markdown
		) {
			refuseReview("review_validation_required", AI_ACCEPT_UPDATE_MESSAGE);
		}
		const result = await applyAccepted(ctx, doc, branch, loaded, merged);
		return { ...result, acceptedCount, hunkCount };
	},
});

export const prepareAcceptBranch = internalQuery({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
		reviewed: v.optional(reviewedValidator),
	},
	handler: async (ctx, args) => {
		const { doc, branch, loaded, merged } = await computeBranchAccept(
			ctx,
			args,
		);
		return {
			ownerBase: loaded.owner.markdown,
			ownerHeadNodeId: doc.currentNodeId,
			branchHeadNodeId: branch.headNodeId,
			ownerUpdatedAt: doc.updatedAt,
			merged,
		};
	},
});

export const commitAcceptBranch = internalMutation({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
		reviewed: v.optional(reviewedValidator),
		expectedOwnerHeadNodeId: v.string(),
		expectedBranchHeadNodeId: v.string(),
		expectedOwnerUpdatedAt: v.number(),
		expectedMerged: v.string(),
	},
	handler: async (ctx, args) => {
		const { doc, branch, loaded, merged } = await computeBranchAccept(
			ctx,
			args,
		);
		if (
			doc.currentNodeId !== args.expectedOwnerHeadNodeId ||
			branch.headNodeId !== args.expectedBranchHeadNodeId ||
			doc.updatedAt !== args.expectedOwnerUpdatedAt ||
			merged !== args.expectedMerged
		) {
			refuseReview(
				"review_changed",
				"The draft or the suggestions changed after you opened this review. Nothing was changed. Check the updated changes and accept again.",
			);
		}
		return await applyAccepted(ctx, doc, branch, loaded, merged);
	},
});

export const prepareAcceptHunks = internalQuery({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
		granularity: diffGranularityValidator,
		acceptedHunks: v.array(v.number()),
		acceptedConflicts: v.optional(v.array(v.number())),
		reviewed: v.optional(reviewedValidator),
	},
	handler: async (ctx, args) => {
		const { doc, branch, loaded, merged, acceptedCount, hunkCount } =
			await computeHunksAccept(ctx, args);
		return {
			ownerBase: loaded.owner.markdown,
			ownerHeadNodeId: doc.currentNodeId,
			branchHeadNodeId: branch.headNodeId,
			ownerUpdatedAt: doc.updatedAt,
			merged,
			acceptedCount,
			hunkCount,
		};
	},
});

export const commitAcceptHunks = internalMutation({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
		granularity: diffGranularityValidator,
		acceptedHunks: v.array(v.number()),
		acceptedConflicts: v.optional(v.array(v.number())),
		reviewed: v.optional(reviewedValidator),
		expectedOwnerHeadNodeId: v.string(),
		expectedBranchHeadNodeId: v.string(),
		expectedOwnerUpdatedAt: v.number(),
		expectedMerged: v.string(),
	},
	handler: async (ctx, args) => {
		const { doc, branch, loaded, merged, acceptedCount, hunkCount } =
			await computeHunksAccept(ctx, args);
		if (
			doc.currentNodeId !== args.expectedOwnerHeadNodeId ||
			branch.headNodeId !== args.expectedBranchHeadNodeId ||
			doc.updatedAt !== args.expectedOwnerUpdatedAt ||
			merged !== args.expectedMerged
		) {
			refuseReview(
				"review_changed",
				"The draft or the suggestions changed after you opened this review. Nothing was changed. Check the updated changes and accept again.",
			);
		}
		const result = await applyAccepted(ctx, doc, branch, loaded, merged);
		return { ...result, acceptedCount, hunkCount };
	},
});

/**
 * Owner-only REJECT of an open branch — status flag only, NO node deletion. The retention
 * cron (convex/retention.ts, plan 014) finishes the job once the branch has
 * been closed past the 30-day window: the abandoned branch nodes are pruned and
 * this `reviewBranches` row is GC'd.
 */
export const rejectBranch = mutation({
	args: {
		documentId: v.id("documents"),
		branchId: v.id("reviewBranches"),
	},
	handler: async (ctx, args) => {
		await requireOwnedDocument(ctx, args.documentId);
		const branch = await requireBranch(ctx, args);
		requireOpenBranch(branch);
		await ctx.db.patch(branch._id, {
			status: "rejected",
			updatedAt: Date.now(),
		});
		return { rejected: true };
	},
});

// ---------------------------------------------------------------------------
// Phase C — reviewer editing session + owner review surface
// ---------------------------------------------------------------------------

type OpenSuggestions = {
	markdown: string;
	/** The reviewer's newest suggestion, which this text includes. */
	headNodeId: string;
	baseNodeId: string;
	baseMarkdown: string;
};

async function wasOwnerTextSince(
	since: number,
	nodeId: string,
	currentNodeId: string,
	path: HistoryPath,
): Promise<boolean> {
	if (nodeId === currentNodeId) return true;
	const node = await path.node(nodeId);
	const wasCurrent = (row: Doc<"docNodes">) =>
		!row.offHead && !isReviewNode(row);
	if (node && node._creationTime >= since && wasCurrent(node)) return true;
	return await path.hasChild(
		nodeId,
		since,
		(child) =>
			wasCurrent(child) && !(node?.offHead && child.origin === ACCEPTED_ORIGIN),
	);
}

async function openSuggestions(args: {
	doc: Doc<"documents">;
	branch: Doc<"reviewBranches">;
	path: HistoryPath;
	ownerMarkdown: string;
	accessSince: number;
	sharedHeadNodeId: string | undefined;
}): Promise<OpenSuggestions | null> {
	const { doc, branch, path, ownerMarkdown, accessSince } = args;
	const fork = await forkNodeId(branch, path);
	if (fork === null) return null;
	const wasShown =
		fork === args.sharedHeadNodeId ||
		fork === branch.shownNodeId ||
		(await wasOwnerTextSince(accessSince, fork, doc.currentNodeId, path));
	if (!wasShown) return null;
	const suggested = await path.text(branch.headNodeId);
	if (suggested === null) return null;
	const { headNodeId } = branch;
	const unchanged = {
		markdown: suggested,
		headNodeId,
		baseNodeId: headNodeId,
		baseMarkdown: suggested,
	};
	if (fork === doc.currentNodeId) return unchanged;
	const base = await path.text(fork);
	if (base === null) return null;
	const merge = mergeBranch(
		base,
		ownerMarkdown,
		suggested,
		MAX_REOPEN_EDIT_LENGTH,
	);
	if (merge.conflicts.length > 0) return unchanged;
	return {
		markdown: merge.markdown,
		headNodeId,
		baseNodeId: doc.currentNodeId,
		baseMarkdown: ownerMarkdown,
	};
}

/**
 * Read a shared document FOR A GRANTEE (access ≥ commenter). `documents.get` is
 * owner-only and returns null for a reviewer, so this is the reviewer-side seed
 * source: it materializes the owner's CURRENT node and returns the title +
 * markdown + the base nodeId the reviewer branch will fork from. A `suggester`
 * with an open branch also gets `suggestions`, their own work to continue, but
 * only if it starts from text the owner has shown them (ADR-30): any other
 * starting point would hand back text the caller was never given.
 *
 * Null when the caller has no access, so a page that is open when a share ends
 * can keep its text.
 *
 * READ-ONLY: this only resolves the share (lazy granteeUserId binding happens on
 * the first reviewerAppend mutation) and never writes the documents row. The
 * reviewer editor seeds ONCE from this; it must NOT bind its live value to this
 * reactive query (plan 010 "editor owns live state").
 */
export const getReviewerDocument = query({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) => {
		const access = await findDocumentAccess(ctx, args.documentId, "commenter");
		if (!access) return null;
		const { doc, role, userId, accessSince, sharedHeadNodeId } = access;
		const path = await HistoryPath.open(ctx, args.documentId);
		const branch =
			role === "suggester"
				? await findOpenBranch(ctx, args.documentId, userId)
				: null;
		// Prefer the materialized current node (canonical) but fall back to the
		// stored markdown if the node graph can't be walked (legacy/edge).
		const markdown = (await path.text(doc.currentNodeId)) ?? doc.markdown;
		return {
			title: doc.title,
			markdown,
			baseNodeId: doc.currentNodeId,
			suggestions:
				branch &&
				(await openSuggestions({
					doc,
					branch,
					path,
					ownerMarkdown: markdown,
					accessSince,
					sharedHeadNodeId,
				})),
		};
	},
});

/**
 * Owner-only: open review branches for a document, enriched for the review
 * surface — each row carries the number of edits it holds and the reviewer's
 * display name (resolved from the matching share, falling back to the user id).
 * Only `status:"open"` branches are returned (accepted/rejected are hidden).
 */
export const listOpenBranches = query({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) => {
		await requireOwnedDocument(ctx, args.documentId);

		const branches = await ctx.db
			.query("reviewBranches")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.filter((q) => q.eq(q.field("status"), "open"))
			.collect();
		if (branches.length === 0) return [];

		// Resolve a friendly reviewer name from the share's invited email. The
		// synthetic AI reviewer has no Clerk user / share, so map its id to the AI
		// display name (mirrors AI_REVIEWER_AUTHOR_NAME in lib/ai/review.ts).
		const shares = await ctx.db
			.query("documentShares")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.collect();
		const nameByUser = new Map<string, string>();
		nameByUser.set(
			AI_REVIEWER_AUTHOR_ID,
			`AI · ${aiModelLabel(AI_REVIEW_MODEL)}`,
		);
		for (const share of shares) {
			if (share.granteeUserId) {
				nameByUser.set(share.granteeUserId, share.granteeEmail);
			}
		}

		branches.sort((a, b) => b.updatedAt - a.updatedAt);
		return branches.map((branch) => ({
			_id: branch._id,
			reviewerUserId: branch.reviewerUserId,
			reviewerName:
				nameByUser.get(branch.reviewerUserId) ?? branch.reviewerUserId,
			baseNodeId: branch.baseNodeId,
			headNodeId: branch.headNodeId,
			nodeCount: branch.nodeCount ?? 1,
			createdAt: branch.createdAt,
			updatedAt: branch.updatedAt,
		}));
	},
});

/**
 * Owner-only: whether a document the owner owns has any OPEN review branches —
 * the cheap gate the studio reads to show a subtle "has feedback" indicator and
 * to gate the "Open review surface" action. Returns 0 for a doc with no open
 * branches (or one the caller doesn't own — same null-safe shape as the owner
 * branch listing, but a non-owner simply gets a thrown access error upstream so
 * this is only ever called for owned docs).
 */
export const openBranchCount = query({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) => {
		await requireOwnedDocument(ctx, args.documentId);
		const branches = await ctx.db
			.query("reviewBranches")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.filter((q) => q.eq(q.field("status"), "open"))
			.collect();
		return branches.length;
	},
});

// ---------------------------------------------------------------------------
// Phase B — comments (anchored, cross-lens, threaded, resolvable)
// ---------------------------------------------------------------------------

const anchorValidator = v.object({
	quote: v.string(),
	prefix: v.string(),
	suffix: v.string(),
	offsetHint: v.number(),
});

/**
 * Add an anchored comment. The CALLER must have at least `commenter` access
 * (owner / suggester pass too). PROGRAMMATIC author seam for plan 011 (cross-cutting
 * rule b): the *attributed* author is separate from the *caller*.
 *
 * - Human path: omit `author` → the comment is attributed to the caller, with a
 *   display name from the Clerk identity, or "Owner" / "Reviewer" without one:
 *   everyone who can comment sees the name, so it is never an email address.
 * - AI / owner-attributed path: pass `author: { authorName, authorId }` to attribute
 *   the comment to a non-caller (e.g. a synthetic AI reviewer `"AI · <model>"`).
 *   This override is **owner-only** — a reviewer cannot spoof another author, but the
 *   owner (and plan 011's AI path, which runs as the owner over their own un-shared
 *   doc) can. Authorization (≥ commenter) still gates the caller regardless.
 */
export const addComment = mutation({
	args: {
		documentId: v.id("documents"),
		anchor: anchorValidator,
		body: v.string(),
		threadParentId: v.optional(v.id("comments")),
		// Optional explicit author override — honored ONLY when the caller is the
		// document owner (the programmatic AI-reviewer seam for plan 011).
		author: v.optional(
			v.object({ authorName: v.string(), authorId: v.string() }),
		),
	},
	handler: async (ctx, args) => {
		const { doc, role, userId } = await requireDocumentAccess(
			ctx,
			args.documentId,
			"commenter",
		);

		const body = args.body.trim();
		if (!body) throw new Error("A comment body is required.");
		const problem = commentSizeProblem({ anchor: args.anchor, body });
		if (problem) refuse("too_large", problem);

		const identity = await ctx.auth.getUserIdentity();
		const callerName =
			publicName(identity?.name) ?? (role === "owner" ? "Owner" : "Reviewer");

		// Attribute to the caller by default; honor an explicit override ONLY for the
		// owner so a reviewer can never spoof another author.
		let authorUserId = userId;
		let authorName = callerName;
		if (args.author) {
			if (role !== "owner") {
				throw new Error(
					"Only the document owner can attribute a comment to another author.",
				);
			}
			if (
				args.author.authorId.length > MAX_USER_ID_LENGTH ||
				args.author.authorName.length > MAX_USER_ID_LENGTH
			) {
				refuse("invalid_argument", "The comment's author name is too long.");
			}
			authorUserId = args.author.authorId;
			authorName = args.author.authorName;
		}

		// A reply must belong to the same document and be a top-level comment (one
		// level of threading — replies-to-replies collapse onto the root thread).
		if (args.threadParentId) {
			const parent = await ctx.db.get(args.threadParentId);
			if (!parent || parent.documentId !== args.documentId) {
				throw new Error("Parent comment not found");
			}
			if (parent.threadParentId) {
				throw new Error("Cannot reply to a reply");
			}
		}

		const comment = {
			documentId: args.documentId,
			authorUserId,
			authorName,
			anchor: args.anchor,
			body,
			threadParentId: args.threadParentId,
			resolved: false,
			createdAt: Date.now(),
		};
		const room = await CommentRoom.open(ctx, {
			documentId: args.documentId,
			authorUserId,
			ownSideUserIds: [
				doc.userId,
				AI_REVIEWER_AUTHOR_ID,
				...(role === "owner" ? [authorUserId] : []),
			],
		});
		if (!room.take(comment)) refuse("comments_full", COMMENTS_FULL_MESSAGE);
		const commentId = await ctx.db.insert("comments", comment);
		return { commentId };
	},
});

/** A name that can be shown to anyone on the document; null for an email. */
function publicName(name: string | undefined): string | null {
	const trimmed = name?.trim();
	return trimmed && !/^\S+@\S+$/.test(trimmed) ? trimmed : null;
}

/**
 * List a document's comments (oldest first), or null without access ≥ commenter.
 * Older rows can hold an email as the name; only the owner and the author see it.
 * Older rows can also be too large to read all at once. The newest are read
 * first, so that comments added under the ADR-53 limits are always listed.
 */
export const listComments = query({
	args: { documentId: v.id("documents") },
	handler: async (ctx, args) => {
		const access = await findDocumentAccess(ctx, args.documentId, "commenter");
		if (!access) return null;
		const { doc, role, userId } = access;
		const nameOf = (comment: Doc<"comments">): string =>
			role === "owner" || comment.authorUserId === userId
				? comment.authorName
				: (publicName(comment.authorName) ??
					(comment.authorUserId === doc.userId ? "Owner" : "Reviewer"));
		const blockedAuthors = new Map<string, boolean>();
		const visible: Doc<"comments">[] = [];
		for await (const row of ctx.db
			.query("comments")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))
			.order("desc")) {
			const isBlocked =
				blockedAuthors.get(row.authorUserId) ??
				(await usersAreBlocked(ctx, userId, row.authorUserId));
			blockedAuthors.set(row.authorUserId, isBlocked);
			if (!isBlocked) visible.push(row);
			if (
				visible.length >= MAX_LISTED_COMMENTS ||
				!(await hasReadRoom(ctx, LIST_READ_RESERVE))
			) {
				break;
			}
		}
		visible.reverse();
		visible.sort((a, b) => a.createdAt - b.createdAt);
		return visible.map((c) => ({
			_id: c._id,
			authorUserId: c.authorUserId,
			authorName: nameOf(c),
			anchor: c.anchor,
			body: c.body,
			threadParentId: c.threadParentId,
			resolved: c.resolved,
			createdAt: c.createdAt,
		}));
	},
});

export const reportComment = mutation({
	args: { commentId: v.id("comments"), reason: v.string() },
	handler: async (ctx, args) => {
		const comment = await ctx.db.get(args.commentId);
		if (!comment) throw new Error("Comment not found");
		const { userId } = await requireDocumentAccess(
			ctx,
			comment.documentId,
			"commenter",
		);
		if (comment.authorUserId === userId) {
			throw new Error("You cannot report your own comment.");
		}
		const reason = args.reason.trim();
		if (!reason) throw new Error("A report reason is required.");
		if (reason.length > MAX_REASON_LENGTH) {
			refuse("too_large", "A report can be up to 2,000 characters.");
		}
		const existing = await ctx.db
			.query("commentReports")
			.withIndex("by_comment_reporter", (q) =>
				q.eq("commentId", args.commentId).eq("reporterUserId", userId),
			)
			.unique();
		if (existing) return { reportId: existing._id, duplicate: true as const };
		const reportId = await ctx.db.insert("commentReports", {
			commentId: args.commentId,
			documentId: comment.documentId,
			reporterUserId: userId,
			reportedUserId: comment.authorUserId,
			reason,
			status: "open",
			createdAt: Date.now(),
		});
		return { reportId, duplicate: false as const };
	},
});

const BLOCKED_SHARE_CLEANUP_BATCH = 128;

export const cleanupBlockedShares = internalMutation({
	args: { blockerUserId: v.string(), blockedUserId: v.string() },
	handler: async (ctx, args) => {
		const block = await ctx.db
			.query("userBlocks")
			.withIndex("by_blocker_blocked", (q) =>
				q
					.eq("blockerUserId", args.blockerUserId)
					.eq("blockedUserId", args.blockedUserId),
			)
			.unique();
		if (!block) return { revoked: 0, complete: true as const };
		const [blockedAsGrantee, blockerAsGrantee] = await Promise.all([
			ctx.db
				.query("documentShares")
				.withIndex("by_owner_grantee_user", (q) =>
					q
						.eq("ownerUserId", args.blockerUserId)
						.eq("granteeUserId", args.blockedUserId),
				)
				.take(BLOCKED_SHARE_CLEANUP_BATCH + 1),
			ctx.db
				.query("documentShares")
				.withIndex("by_owner_grantee_user", (q) =>
					q
						.eq("ownerUserId", args.blockedUserId)
						.eq("granteeUserId", args.blockerUserId),
				)
				.take(BLOCKED_SHARE_CLEANUP_BATCH + 1),
		]);
		const shares = [
			...blockedAsGrantee.slice(0, BLOCKED_SHARE_CLEANUP_BATCH),
			...blockerAsGrantee.slice(0, BLOCKED_SHARE_CLEANUP_BATCH),
		];
		for (const share of shares) await ctx.db.delete(share._id);
		const complete =
			blockedAsGrantee.length <= BLOCKED_SHARE_CLEANUP_BATCH &&
			blockerAsGrantee.length <= BLOCKED_SHARE_CLEANUP_BATCH;
		if (!complete) {
			await ctx.scheduler.runAfter(
				0,
				internal.review.cleanupBlockedShares,
				args,
			);
		}
		return { revoked: shares.length, complete };
	},
});

export const blockUser = mutation({
	args: { userId: v.string() },
	handler: async (ctx, args) => {
		const blockerUserId = await requireUserId(ctx);
		const blockedUserId = args.userId.trim();
		if (
			!blockedUserId ||
			blockedUserId.length > MAX_USER_ID_LENGTH ||
			blockedUserId === blockerUserId ||
			blockedUserId === AI_REVIEWER_AUTHOR_ID
		) {
			throw new Error("Invalid user to block.");
		}
		const existing = await ctx.db
			.query("userBlocks")
			.withIndex("by_blocker_blocked", (q) =>
				q.eq("blockerUserId", blockerUserId).eq("blockedUserId", blockedUserId),
			)
			.unique();
		if (!existing) {
			await ctx.db.insert("userBlocks", {
				blockerUserId,
				blockedUserId,
				createdAt: Date.now(),
			});
		}
		await ctx.scheduler.runAfter(0, internal.review.cleanupBlockedShares, {
			blockerUserId,
			blockedUserId,
		});
		return { blocked: true as const };
	},
});

/**
 * Resolve or unresolve a comment. Allowed for the comment's AUTHOR or the document
 * OWNER (any other grantee is rejected). Resolving the thread root resolves the
 * whole thread implicitly via the panel's grouping — replies keep their own flag.
 */
export const setCommentResolved = mutation({
	args: { commentId: v.id("comments"), resolved: v.boolean() },
	handler: async (ctx, args) => {
		const comment = await ctx.db.get(args.commentId);
		if (!comment) throw new Error("Comment not found");
		const { role, userId } = await requireDocumentAccess(
			ctx,
			comment.documentId,
			"commenter",
		);
		if (comment.authorUserId !== userId && role !== "owner") {
			throw new Error("Only the author or the document owner can do that.");
		}
		await ctx.db.patch(args.commentId, { resolved: args.resolved });
		return { resolved: args.resolved };
	},
});

/**
 * Delete a comment. Allowed for the comment's AUTHOR or the document OWNER. When a
 * thread root is deleted, its replies are deleted too (no dangling threads).
 */
export const removeComment = mutation({
	args: { commentId: v.id("comments") },
	handler: async (ctx, args) => {
		const comment = await ctx.db.get(args.commentId);
		if (!comment) throw new Error("Comment not found");
		const { role, userId } = await requireDocumentAccess(
			ctx,
			comment.documentId,
			"commenter",
		);
		if (comment.authorUserId !== userId && role !== "owner") {
			throw new Error("Only the author or the document owner can do that.");
		}

		await ctx.db.delete(args.commentId);
		if (!comment.threadParentId) await drainReplies(ctx, args.commentId);
		return { removed: true };
	},
});

async function drainReplies(
	ctx: MutationCtx,
	threadParentId: Id<"comments">,
): Promise<void> {
	const pass = new PurgePass(ctx, REPLY_REMOVAL_BATCH);
	const isDone = await pass.drain(
		ctx.db
			.query("comments")
			.withIndex("by_thread", (q) => q.eq("threadParentId", threadParentId)),
	);
	if (!isDone) {
		await ctx.scheduler.runAfter(0, internal.review.removeReplies, {
			threadParentId,
		});
	}
}

export const removeReplies = internalMutation({
	args: { threadParentId: v.id("comments") },
	handler: async (ctx, args) => await drainReplies(ctx, args.threadParentId),
});
