"use client";

import { Button } from "@/components/ui/button";
import type { useAiReview } from "@/lib/ai/use-ai-review";

type AiReviewPanelProps = {
	review: Pick<
		ReturnType<typeof useAiReview>,
		"state" | "summary" | "error" | "reconcile"
	>;
	onRetry: () => void;
	onOpenReview: () => void;
};

export function AiReviewPanel({
	review,
	onRetry,
	onOpenReview,
}: AiReviewPanelProps) {
	const { state, summary, error, reconcile } = review;
	return (
		<div
			className="flex flex-col gap-[var(--space-3)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]"
			aria-live="polite"
		>
			{state === "loading" && (
				<p className="px-[var(--space-1)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
					Reading your draft and adding comments…
				</p>
			)}
			{state === "error" && (
				<div className="flex flex-col gap-[var(--space-3)]">
					<p role="alert">{error}</p>
					<Button
						size="sm"
						variant="outline"
						className="self-start"
						onClick={onRetry}
					>
						Try again
					</Button>
				</div>
			)}
			{state === "outcome-unknown" && (
				<div className="flex flex-col gap-[var(--space-3)] px-[var(--space-1)] py-[var(--space-4)]">
					<p className="text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]">
						{error}
					</p>
					<Button
						size="sm"
						variant="outline"
						className="self-start"
						onClick={() => void reconcile()}
					>
						Check status
					</Button>
				</div>
			)}
			{state === "done" && summary && (
				<div className="flex flex-col gap-[var(--space-3)] px-[var(--space-1)] py-[var(--space-2)]">
					{summary.commentsTotal === 0 && summary.editsTotal === 0 ? (
						<p className="text-[length:var(--text-ui-sm)] leading-[var(--leading-ui)] text-[var(--color-ink-tertiary)]">
							No comments. Nothing stood out.
						</p>
					) : (
						<>
							<p className="text-[length:var(--text-ui-sm)] leading-[var(--leading-ui)] text-[var(--color-ink-secondary)]">
								Placed {summary.commentsPlaced} of {summary.commentsTotal}{" "}
								comment{summary.commentsTotal === 1 ? "" : "s"}
								{summary.editsTotal > 0 && (
									<>
										{" "}
										and {summary.editsPlaced} of {summary.editsTotal} edit
										{summary.editsTotal === 1 ? "" : "s"} to review
									</>
								)}
								.
							</p>
							{(summary.commentsDropped > 0 || summary.editsDropped > 0) && (
								<p className="text-[length:var(--text-ui-sm)] leading-[var(--leading-ui)] text-[var(--color-ink-tertiary)]">
									{summary.commentsDropped + summary.editsDropped} could not be
									anchored and {""}
									{summary.commentsDropped + summary.editsDropped === 1
										? "was"
										: "were"}{" "}
									skipped.
								</p>
							)}
							{(summary.commentsPlaced > 0 || summary.editsPlaced > 0) && (
								<Button
									size="sm"
									variant="outline"
									className="self-start"
									onClick={onOpenReview}
								>
									Open the comments
								</Button>
							)}
						</>
					)}
				</div>
			)}
			{state === "done" && (
				<p className="text-[var(--color-ink-tertiary)]">
					Comments are in Comments. Suggested edits wait for you to accept or
					reject them.
				</p>
			)}
		</div>
	);
}
