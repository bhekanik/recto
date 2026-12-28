"use client";

import { useAuth } from "@clerk/nextjs";
import { useMutation } from "convex/react";
import { Check, CornerDownRight, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { QueryFailed } from "@/components/query-failed";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { timeFmt } from "@/lib/format";
import type { CommentAnchor } from "@/lib/review/anchor";
import { useAccessQuery } from "@/lib/review/use-access-query";
import { classifyRefusal } from "@/lib/sync/refusal";
import { askConfirm } from "@/lib/ui/ask";
import { jumpBehavior } from "@/lib/ui/motion";
import { takeFocusWhenFree } from "@/lib/ui/take-focus";
import { toast } from "@/lib/ui/toast";
import { cn } from "@/lib/utils";

type CommentRow = {
	_id: Id<"comments">;
	authorUserId: string;
	authorName: string;
	anchor: CommentAnchor;
	body: string;
	threadParentId?: Id<"comments">;
	resolved: boolean;
	createdAt: number;
};

/** A pending comment draft captured from the active editor's selection. */
export type CommentDraft = { anchor: CommentAnchor };

type CommentsPanelProps = {
	documentId: Id<"documents">;
	/** Whether the active user owns the document (can resolve/delete any comment). */
	isOwner: boolean;
	/** A selection captured for a new comment, or null (then show a hint). */
	draft: CommentDraft | null;
	/** A comment to scroll into view + flash (its editor highlight was clicked). */
	focusedCommentId: string | null;
	/** Clear the focused comment (after the flash plays). */
	onClearFocusedComment: () => void;
	/** Clear the captured draft (after submit/cancel). */
	onClearDraft: () => void;
	/** Scroll the editor to a comment's anchor. */
	onJumpToComment: (anchor: CommentAnchor) => void;
};

function notPosted(error: unknown, what: "comment" | "reply"): string {
	const { code, message } = classifyRefusal(error);
	return code ? message : `The ${what} was not posted. Try again.`;
}

/**
 * Threaded comments for the active document. All writes go through the Convex
 * mutations; the panel only reads and never rebinds the editor's value.
 */
export function CommentsPanel({
	documentId,
	isOwner,
	draft,
	focusedCommentId,
	onClearFocusedComment,
	onClearDraft,
	onJumpToComment,
}: CommentsPanelProps) {
	const { userId } = useAuth();
	const {
		data: comments,
		error,
		retry,
	} = useAccessQuery(api.review.listComments, { documentId });

	const addComment = useMutation(api.review.addComment);
	const setResolved = useMutation(api.review.setCommentResolved);
	const removeComment = useMutation(api.review.removeComment);

	const [draftBody, setDraftBody] = useState("");
	const [replyTo, setReplyTo] = useState<Id<"comments"> | null>(null);
	const [replyBody, setReplyBody] = useState("");
	const [pending, setPending] = useState(false);
	// Synchronous in-flight guard for comment/reply submits. A state flag (`pending`)
	// flips only after React commits, so ⌘/Ctrl+Enter + a fast click (or a double
	// click) could both pass the check and fire addComment twice → a duplicate
	// comment (addComment has no idempotency key). This ref is set at call entry,
	// before any await, so the second caller bails immediately. `pending` stays for
	// the disabled-button UX.
	const submittingRef = useRef(false);

	const draftRef = useRef<HTMLTextAreaElement | null>(null);
	const replyTriggersRef = useRef(new Map<string, HTMLButtonElement>());
	const commentNodesRef = useRef(new Map<string, HTMLLIElement>());

	// Focus the composer the moment a selection is captured for a new comment.
	useEffect(() => {
		if (!draft) return;
		setDraftBody("");
		let stopWaiting = () => {};
		const frame = requestAnimationFrame(() => {
			if (draftRef.current) stopWaiting = takeFocusWhenFree(draftRef.current);
		});
		return () => {
			cancelAnimationFrame(frame);
			stopWaiting();
		};
	}, [draft]);

	// A highlight was clicked (editor→panel): scroll that comment's row into view and
	// flash it briefly. `comments` is a dependency so a click that arrives before the
	// list has loaded still resolves once the row mounts. The flash class is removed
	// after the animation, and the focused id is cleared so re-clicking the same
	// comment re-triggers the flash.
	// biome-ignore lint/correctness/useExhaustiveDependencies: comments retriggers the lookup once rows mount; onClearFocusedComment is a stable setter
	useEffect(() => {
		if (!focusedCommentId) return;
		const node = commentNodesRef.current.get(focusedCommentId);
		if (!node) return;
		node.scrollIntoView({ block: "center", behavior: jumpBehavior() });
		node.classList.add("recto-comment-flash");
		const timer = window.setTimeout(() => {
			node.classList.remove("recto-comment-flash");
			onClearFocusedComment();
		}, 1200);
		return () => window.clearTimeout(timer);
	}, [focusedCommentId, comments]);

	// Group into top-level threads + their replies, oldest first (list is sorted).
	const threads = useMemo(() => {
		const roots: CommentRow[] = [];
		const repliesByParent = new Map<string, CommentRow[]>();
		for (const c of comments ?? []) {
			if (c.threadParentId) {
				const arr = repliesByParent.get(c.threadParentId) ?? [];
				arr.push(c);
				repliesByParent.set(c.threadParentId, arr);
			} else {
				roots.push(c);
			}
		}
		return roots.map((root) => ({
			root,
			replies: repliesByParent.get(root._id) ?? [],
		}));
	}, [comments]);

	const toggleResolved = useCallback(
		(comment: CommentRow) => {
			setResolved({
				commentId: comment._id,
				resolved: !comment.resolved,
			}).catch(() => toast("The comment was not changed. Try again.", "error"));
		},
		[setResolved],
	);

	const listRef = useRef<HTMLDivElement>(null);
	const deleteComment = useCallback(
		async (comment: CommentRow, replies: number) => {
			const repliesNote =
				replies === 0
					? ""
					: `Its ${replies === 1 ? "reply is" : `${replies} replies are`} deleted too. `;
			const sure = await askConfirm({
				title: "Delete this comment?",
				description: `${repliesNote}You can't undo this.`,
				confirm: "Delete comment",
			});
			if (!sure) return;
			removeComment({ commentId: comment._id }).then(
				() => listRef.current?.focus(),
				() => toast("The comment was not deleted. Try again.", "error"),
			);
		},
		[removeComment],
	);

	const canModerate = useCallback(
		(c: CommentRow) => isOwner || c.authorUserId === userId,
		[isOwner, userId],
	);

	const submitDraft = useCallback(async () => {
		if (!draft) return;
		const body = draftBody.trim();
		if (!body) return;
		if (submittingRef.current) return; // a submit is already in flight
		submittingRef.current = true;
		setPending(true);
		try {
			await addComment({ documentId, anchor: draft.anchor, body });
			setDraftBody("");
			onClearDraft();
		} catch (error) {
			toast(notPosted(error, "comment"), "error");
		} finally {
			submittingRef.current = false;
			setPending(false);
		}
	}, [addComment, documentId, draft, draftBody, onClearDraft]);

	const closeReply = useCallback((parentId: Id<"comments">) => {
		setReplyTo(null);
		setReplyBody("");
		requestAnimationFrame(() => {
			replyTriggersRef.current.get(parentId)?.focus();
		});
	}, []);

	const submitReply = useCallback(
		async (parentId: Id<"comments">, anchor: CommentAnchor) => {
			const body = replyBody.trim();
			if (!body) return;
			if (submittingRef.current) return; // a submit is already in flight
			submittingRef.current = true;
			setPending(true);
			try {
				await addComment({
					documentId,
					anchor,
					body,
					threadParentId: parentId,
				});
				setReplyBody("");
				setReplyTo(null);
			} catch (error) {
				toast(notPosted(error, "reply"), "error");
			} finally {
				submittingRef.current = false;
				setPending(false);
			}
		},
		[addComment, documentId, replyBody],
	);

	const composerClass =
		"w-full resize-none rounded-[var(--radius-sm)] border border-[var(--color-line)] bg-[var(--color-bg-app)] px-[var(--space-2)] py-1.5 text-[length:var(--text-ui-sm)] text-[var(--color-ink-primary)] outline-none placeholder:text-[var(--color-ink-tertiary)] focus:border-[var(--color-accent)]";

	return (
		<div className="flex flex-col">
			{/* New-comment composer (shown once a selection is captured). */}
			{draft && (
				<div className="shrink-0 border-b border-[var(--color-line)] bg-[var(--color-bg-app)] px-[var(--space-3)] py-[var(--space-3)]">
					<p className="mb-1.5 text-[0.6875rem] text-[var(--color-ink-tertiary)]">
						Commenting on:{" "}
						<span className="text-[var(--color-ink-secondary)]">
							“{draft.anchor.quote.slice(0, 80)}
							{draft.anchor.quote.length > 80 ? "…" : ""}”
						</span>
					</p>
					<textarea
						ref={draftRef}
						value={draftBody}
						onChange={(e) => setDraftBody(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
								e.preventDefault();
								void submitDraft();
							}
						}}
						rows={3}
						placeholder="Write a comment"
						aria-label="New comment"
						className={composerClass}
					/>
					<div className="mt-1.5 flex justify-end gap-[var(--space-2)]">
						<Button
							variant="ghost"
							size="sm"
							onClick={() => {
								setDraftBody("");
								onClearDraft();
							}}
						>
							Cancel
						</Button>
						<Button
							size="sm"
							disabled={pending || !draftBody.trim()}
							onClick={() => void submitDraft()}
						>
							{pending ? "Posting…" : "Comment"}
						</Button>
					</div>
				</div>
			)}

			<div
				ref={listRef}
				tabIndex={-1}
				className="px-[var(--space-2)] py-[var(--space-2)] outline-none"
			>
				{comments !== null && !comments?.length && error ? (
					<QueryFailed onRetry={retry}>The comments did not load.</QueryFailed>
				) : comments === undefined ? (
					<p className="px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
						Loading…
					</p>
				) : comments === null ? (
					<p className="px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
						You can no longer see the comments on this draft.
					</p>
				) : threads.length === 0 ? (
					<p className="px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
						{draft
							? "Write your first comment above."
							: "No comments yet. Select some text, then choose Comment."}
					</p>
				) : (
					<ul className="flex flex-col gap-[var(--space-2)]">
						{threads.map(({ root, replies }) => (
							<li
								key={root._id}
								ref={(node) => {
									if (node) commentNodesRef.current.set(root._id, node);
									else commentNodesRef.current.delete(root._id);
								}}
								className="rounded-[var(--radius-md)] border border-[var(--color-line)] bg-[var(--color-bg-app)] p-[var(--space-2)]"
							>
								<CommentItem
									comment={root}
									canModerate={canModerate(root)}
									onJump={() => onJumpToComment(root.anchor)}
									onToggleResolved={() => toggleResolved(root)}
									onDelete={() => void deleteComment(root, replies.length)}
								/>

								{replies.length > 0 && (
									<ul className="mt-[var(--space-1)] flex flex-col gap-[var(--space-1)] border-l border-[var(--color-line)] pl-[var(--space-2)]">
										{replies.map((reply) => (
											<li key={reply._id}>
												<CommentItem
													comment={reply}
													canModerate={canModerate(reply)}
													onDelete={() => void deleteComment(reply, 0)}
												/>
											</li>
										))}
									</ul>
								)}

								{/* Reply composer for this thread. */}
								{replyTo === root._id ? (
									<div className="mt-[var(--space-2)]">
										<textarea
											value={replyBody}
											onChange={(e) => setReplyBody(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
													e.preventDefault();
													void submitReply(root._id, root.anchor);
												}
												if (e.key === "Escape") {
													e.stopPropagation();
													closeReply(root._id);
												}
											}}
											rows={2}
											placeholder="Reply"
											aria-label="Reply"
											className={composerClass}
											// biome-ignore lint/a11y/noAutofocus: composer opened by an explicit user action
											autoFocus
										/>
										<div className="mt-1 flex justify-end gap-[var(--space-2)]">
											<Button
												variant="ghost"
												size="sm"
												onClick={() => closeReply(root._id)}
											>
												Cancel
											</Button>
											<Button
												size="sm"
												disabled={pending || !replyBody.trim()}
												onClick={() => void submitReply(root._id, root.anchor)}
											>
												{pending ? "Posting…" : "Reply"}
											</Button>
										</div>
									</div>
								) : (
									<button
										ref={(node) => {
											if (node) replyTriggersRef.current.set(root._id, node);
											else replyTriggersRef.current.delete(root._id);
										}}
										type="button"
										onClick={() => {
											setReplyTo(root._id);
											setReplyBody("");
										}}
										className="mt-1 inline-flex min-h-6 items-center gap-1 text-[0.6875rem] text-[var(--color-ink-tertiary)] transition-colors hover:text-[var(--color-ink-secondary)]"
									>
										<CornerDownRight aria-hidden className="size-3" />
										Reply
									</button>
								)}
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}

type CommentItemProps = {
	comment: CommentRow;
	canModerate: boolean;
	onJump?: () => void;
	onToggleResolved?: () => void;
	onDelete: () => void;
};

function CommentItem({
	comment,
	canModerate,
	onJump,
	onToggleResolved,
	onDelete,
}: CommentItemProps) {
	return (
		<div>
			<div className="flex items-center justify-between gap-[var(--space-2)]">
				<div className="flex min-w-0 items-center gap-[var(--space-2)]">
					<span className="truncate text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-primary)]">
						{comment.authorName}
					</span>
					<span className="shrink-0 text-[0.625rem] text-[var(--color-ink-tertiary)]">
						{timeFmt.format(comment.createdAt)}
					</span>
					{comment.resolved && (
						<span className="flex shrink-0 items-center gap-1 text-[0.6875rem] text-[var(--color-ink-secondary)]">
							<Check aria-hidden className="size-3" />
							Resolved
						</span>
					)}
				</div>
				{canModerate && (
					<div className="flex shrink-0 items-center gap-0.5">
						{onToggleResolved && (
							<button
								type="button"
								onClick={onToggleResolved}
								aria-label={comment.resolved ? "Reopen" : "Resolve"}
								title={comment.resolved ? "Reopen" : "Resolve"}
								className="flex size-6 items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-ink-tertiary)] transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-ink-primary)]"
							>
								{comment.resolved ? (
									<RotateCcw aria-hidden className="size-3.5" />
								) : (
									<Check aria-hidden className="size-3.5" />
								)}
							</button>
						)}
						<button
							type="button"
							onClick={onDelete}
							aria-label="Delete comment"
							title="Delete"
							className="flex size-6 items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-ink-tertiary)] transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-danger)]"
						>
							<Trash2 aria-hidden className="size-3.5" />
						</button>
					</div>
				)}
			</div>

			{/* Anchor quote — click to jump (root comments only). */}
			{onJump && (
				<button
					type="button"
					onClick={onJump}
					className="mt-0.5 block min-h-6 w-full truncate border-l-2 border-[var(--color-comment)] pl-[var(--space-2)] text-left text-[0.6875rem] text-[var(--color-ink-secondary)] hover:underline"
					title="Jump to highlighted text"
				>
					“{comment.anchor.quote.slice(0, 80)}
					{comment.anchor.quote.length > 80 ? "…" : ""}”
				</button>
			)}

			<p
				className={cn(
					"mt-1 whitespace-pre-wrap text-[length:var(--text-ui-sm)]",
					comment.resolved
						? "text-[var(--color-ink-tertiary)]"
						: "text-[var(--color-ink-primary)]",
				)}
			>
				{comment.body}
			</p>
		</div>
	);
}
