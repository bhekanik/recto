import type { GenericMutationCtx } from "convex/server";
import { getDocumentSize } from "convex/values";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { hasReadRoom } from "./readRoom";

const MIB = 1024 * 1024;

export const MAX_COMMENT_LENGTH = 20_000;
export const MAX_QUOTE_LENGTH = 10_000;
export const MAX_CONTEXT_LENGTH = 1_000;
export const AUTHOR_COMMENTS = { rows: 2_000, bytes: 2 * MIB };
export const REVIEWER_COMMENTS = { rows: 4_000, bytes: 8 * MIB };
export const MAX_LISTED_COMMENTS = 8_000;
const COUNT_READ_RESERVE = 3 * MIB;

export const COMMENTS_FULL_MESSAGE =
	"This draft has reached its limit of comments. Delete some, or ask its owner to, then post this again.";

type NewComment = Omit<Doc<"comments">, "_id" | "_creationTime">;

export function commentSizeProblem(
	comment: Pick<NewComment, "anchor" | "body">,
): string | null {
	const { anchor, body } = comment;
	if (body.length > MAX_COMMENT_LENGTH) {
		return "A comment can be up to 20,000 characters. Make this one shorter, then post it again.";
	}
	if (
		anchor.quote.length > MAX_QUOTE_LENGTH ||
		anchor.prefix.length > MAX_CONTEXT_LENGTH ||
		anchor.suffix.length > MAX_CONTEXT_LENGTH
	) {
		return "The text you selected is too long for one comment. Select less text, then try again.";
	}
	return null;
}

export class CommentRoom {
	private rows: number;
	private bytes: number;

	private constructor(rows: number, bytes: number) {
		this.rows = rows;
		this.bytes = bytes;
	}

	static async open(
		ctx: GenericMutationCtx<DataModel>,
		args: {
			documentId: Id<"documents">;
			authorUserId: string;
			ownSideUserIds: readonly string[];
		},
	): Promise<CommentRoom> {
		const author = { ...AUTHOR_COMMENTS };
		const reviewers = { ...REVIEWER_COMMENTS };
		const isReviewer = !args.ownSideUserIds.includes(args.authorUserId);
		for await (const row of ctx.db
			.query("comments")
			.withIndex("by_document", (q) => q.eq("documentId", args.documentId))) {
			if (!(await hasReadRoom(ctx, COUNT_READ_RESERVE))) {
				return new CommentRoom(0, 0);
			}
			const size = getDocumentSize(row);
			if (row.authorUserId === args.authorUserId) {
				author.rows -= 1;
				author.bytes -= size;
			}
			if (!args.ownSideUserIds.includes(row.authorUserId)) {
				reviewers.rows -= 1;
				reviewers.bytes -= size;
			}
		}
		return isReviewer
			? new CommentRoom(
					Math.min(author.rows, reviewers.rows),
					Math.min(author.bytes, reviewers.bytes),
				)
			: new CommentRoom(author.rows, author.bytes);
	}

	take(row: NewComment): boolean {
		const size = getDocumentSize(row);
		if (this.rows < 1 || size > this.bytes) return false;
		this.rows -= 1;
		this.bytes -= size;
		return true;
	}
}
