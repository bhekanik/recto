"use client";

import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Check, GitBranch, X } from "lucide-react";
import {
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { QueryFailed } from "@/components/query-failed";
import {
	DiffHunksBody,
	DiffRunsBody,
	DiffRunsToggle,
} from "@/components/review/diff-runs-view";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { AI_REVIEWER_AUTHOR_ID } from "@/lib/ai/review";
import { timeFmt } from "@/lib/format";
import { groupHunks, withoutUnchangedFrontmatter } from "@/lib/history/diff";
import { useLiveQuery } from "@/lib/live-query/use-live-query";
import { previewRuns } from "@/lib/review/merge";
import { useStudioSettingsContext } from "@/lib/studio/settings-context";
import { classifyRefusal } from "@/lib/sync/refusal";
import { askConfirm } from "@/lib/ui/ask";

type Reviewed = FunctionReturnType<typeof api.review.getBranchDiff>["reviewed"];

type HunkSelection = {
	granularity: "word" | "line";
	acceptedHunks: number[];
	acceptedConflicts: number[];
};

type ReviewSurfaceProps = {
	documentId: Id<"documents">;
	open: boolean;
	onClose: () => void;
	onShare?: () => void;
	/** Takes the focus on close when the control that opened this is gone. */
	returnFocusTo?: RefObject<HTMLElement | null>;
};

function keepFocusIn(panel: HTMLElement | null, event: KeyboardEvent): void {
	const stops = panel?.querySelectorAll<HTMLElement>(
		"button:not(:disabled), [tabindex='0']",
	);
	const first = stops?.[0];
	const last = stops?.[stops.length - 1];
	if (!panel || !first || !last) return;
	const { activeElement } = document;
	const isInside = panel.contains(activeElement) && activeElement !== panel;
	const isAtEdge = activeElement === (event.shiftKey ? first : last);
	if (isInside && !isAtEdge) return;
	event.preventDefault();
	(event.shiftKey ? last : first).focus();
}

/**
 * Owner review surface (plan 010 Phase C). Modeled on history-panel.tsx chrome
 * (fixed right aside, recto-panel, scrim, Escape-to-close, focus restore). Lists
 * the OPEN review branches for a document the owner owns; for the expanded branch
 * it word-diffs the live document against the result of merging the branch into it
 * (`review.getBranchDiff` → `previewRuns`, reusing the EXACT inline/side-by-side
 * render block from history-panel.tsx and the user's diff granularity/layout
 * toggles from plan 001), and offers Accept (additive merge forward via
 * `review.acceptBranch`) / Reject (`review.rejectBranch`). After accept/reject the
 * branch leaves `listOpenBranches` and the list updates reactively.
 */
export function ReviewSurface({
	documentId,
	open,
	onClose,
	onShare,
	returnFocusTo,
}: ReviewSurfaceProps) {
	const branchList = useLiveQuery(
		api.review.listOpenBranches,
		open ? { documentId } : "skip",
	);
	const { data: branches } = branchList;
	const acceptBranch = useMutation(api.review.acceptBranch);
	const acceptHunks = useMutation(api.review.acceptHunks);
	const acceptAiBranch = useAction(api.ai.review.acceptBranch);
	const acceptAiHunks = useAction(api.ai.review.acceptHunks);
	const rejectBranch = useMutation(api.review.rejectBranch);

	const {
		diffGranularity,
		diffLayout,
		toggleDiffGranularity,
		toggleDiffLayout,
	} = useStudioSettingsContext();

	const [expanded, setExpanded] = useState<Id<"reviewBranches"> | null>(null);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// Auto-expand the first branch when the panel opens; collapse selection if the
	// expanded branch disappears (accepted/rejected away).
	useEffect(() => {
		if (!open) {
			setExpanded(null);
			setError(null);
			return;
		}
		if (!branches) return;
		if (branches.length === 0) {
			setExpanded(null);
			return;
		}
		if (!expanded || !branches.some((b) => b._id === expanded)) {
			setExpanded(branches[0]?._id ?? null);
		}
	}, [open, branches, expanded]);

	const panelRef = useRef<HTMLDivElement>(null);
	const restoreFocusRef = useRef<HTMLElement | null>(null);
	useEffect(() => {
		if (open) {
			restoreFocusRef.current = document.activeElement as HTMLElement | null;
			panelRef.current?.focus();
		} else if (restoreFocusRef.current) {
			const opener = restoreFocusRef.current;
			restoreFocusRef.current = null;
			(opener.isConnected ? opener : returnFocusTo?.current)?.focus();
		}
	}, [open, returnFocusTo]);

	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (document.querySelector("[role=alertdialog]")) return;
			if (e.key === "Escape") {
				e.preventDefault();
				onClose();
			} else if (e.key === "Tab") {
				keepFocusIn(panelRef.current, e);
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [open, onClose]);

	const resolve = useCallback(async (request: () => Promise<unknown>) => {
		setPending(true);
		setError(null);
		try {
			await request();
		} catch (cause) {
			setError(classifyRefusal(cause).message);
		} finally {
			setPending(false);
		}
	}, []);

	const handleReject = async (branchId: Id<"reviewBranches">) => {
		const sure = await askConfirm({
			title: "Reject these suggestions?",
			description:
				"Your document stays as it is. You can't open these suggestions again.",
			confirm: "Reject suggestions",
		});
		if (sure) await resolve(() => rejectBranch({ documentId, branchId }));
	};

	if (!open) return null;

	return (
		<div className="fixed inset-y-0 right-0 z-[90] flex">
			<button
				type="button"
				aria-label="Close review"
				className="recto-scrim absolute inset-0 -left-[100vw]"
				onClick={onClose}
			/>
			<div
				ref={panelRef}
				tabIndex={-1}
				className="recto-panel relative z-10 flex h-full w-[min(26rem,100vw)] flex-col rounded-none border-y-0 border-r-0 border-l outline-none"
				role="dialog"
				aria-modal="true"
				aria-labelledby="recto-review-title"
			>
				<div className="flex shrink-0 items-center justify-between border-b border-[var(--color-line)] px-[var(--space-4)] py-[var(--space-3)]">
					<h2
						id="recto-review-title"
						className="flex items-center gap-1.5 text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-secondary)]"
					>
						<GitBranch aria-hidden className="size-3.5" /> Review suggestions
					</h2>
					<Button
						variant="ghost"
						size="icon-sm"
						onClick={onClose}
						aria-label="Close review"
						className="text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink-primary)]"
					>
						<X aria-hidden className="size-4" />
					</Button>
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto px-[var(--space-2)] py-[var(--space-2)]">
					{error && (
						<Alert
							variant="destructive"
							className="mb-[var(--space-2)] flex items-start justify-between gap-[var(--space-2)]"
						>
							<AlertDescription>{error}</AlertDescription>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Dismiss error"
								onClick={() => setError(null)}
								className="-mr-1 -mt-1 shrink-0"
							>
								<X aria-hidden className="size-3.5" />
							</Button>
						</Alert>
					)}
					{!branches?.length && branchList.error ? (
						<QueryFailed onRetry={branchList.retry}>
							The suggestions did not load.
						</QueryFailed>
					) : branches === undefined ? (
						<p className="px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
							Loading…
						</p>
					) : branches.length === 0 ? (
						<div className="flex flex-col items-center gap-[var(--space-2)] px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
							<p>No open suggestions. Share this draft to collect feedback.</p>
							{onShare && (
								<Button size="sm" variant="outline" onClick={onShare}>
									Share this draft
								</Button>
							)}
						</div>
					) : (
						<ul className="flex flex-col gap-[var(--space-2)]">
							{branches.map((branch) => (
								<li
									key={branch._id}
									className="rounded-[var(--radius-md)] border border-[var(--color-line)] bg-[var(--color-bg-app)]"
								>
									<button
										type="button"
										onClick={() =>
											setExpanded((cur) =>
												cur === branch._id ? null : branch._id,
											)
										}
										className="flex w-full items-center gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)] text-left"
										aria-expanded={expanded === branch._id}
									>
										<span className="min-w-0 flex-1 truncate text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-primary)]">
											{branch.reviewerName}
										</span>
										<span className="shrink-0 text-[0.6875rem] text-[var(--color-ink-tertiary)]">
											{branch.nodeCount} edit
											{branch.nodeCount === 1 ? "" : "s"}
										</span>
										<span className="shrink-0 text-[0.625rem] text-[var(--color-ink-tertiary)]">
											{timeFmt.format(branch.updatedAt)}
										</span>
									</button>

									{expanded === branch._id && (
										<BranchDiff
											documentId={documentId}
											branchId={branch._id}
											granularity={diffGranularity}
											layout={diffLayout}
											onToggleGranularity={toggleDiffGranularity}
											onToggleLayout={toggleDiffLayout}
											pending={pending}
											onAccept={(reviewed) =>
												void resolve(() =>
													(branch.reviewerUserId === AI_REVIEWER_AUTHOR_ID
														? acceptAiBranch
														: acceptBranch)({
														documentId,
														branchId: branch._id,
														reviewed,
													}),
												)
											}
											onReject={() => void handleReject(branch._id)}
											onAcceptHunks={(reviewed, selection) =>
												void resolve(() =>
													(branch.reviewerUserId === AI_REVIEWER_AUTHOR_ID
														? acceptAiHunks
														: acceptHunks)({
														documentId,
														branchId: branch._id,
														reviewed,
														...selection,
													}),
												)
											}
										/>
									)}
								</li>
							))}
						</ul>
					)}
				</div>
			</div>
		</div>
	);
}

type BranchDiffProps = {
	documentId: Id<"documents">;
	branchId: Id<"reviewBranches">;
	granularity: "word" | "line";
	layout: "inline" | "side-by-side";
	onToggleGranularity: () => void;
	onToggleLayout: () => void;
	pending: boolean;
	onAccept: (reviewed: Reviewed) => void;
	onReject: () => void;
	onAcceptHunks: (reviewed: Reviewed, selection: HunkSelection) => void;
};

function BranchDiff({
	documentId,
	branchId,
	granularity: chosenGranularity,
	layout,
	onToggleGranularity,
	onToggleLayout,
	pending,
	onAccept,
	onReject,
	onAcceptHunks,
}: BranchDiffProps) {
	const {
		data: diff,
		error,
		retry,
	} = useLiveQuery(api.review.getBranchDiff, { documentId, branchId });
	const wordsUnavailable = diff?.conflictHunks.word === null;
	const granularity = wordsUnavailable ? "line" : chosenGranularity;

	// Diff the LIVE document (current) against the merged result, so the runs are
	// exactly what accepting writes, and the hunks are the server's (ADR-40).
	const runs = useMemo(() => {
		if (!diff) return null;
		const preview = previewRuns(
			diff.currentMarkdown,
			diff.branchMarkdown,
			granularity,
		);
		return preview && withoutUnchangedFrontmatter(preview.runs);
	}, [diff, granularity]);

	const hunks = useMemo(() => (runs ? groupHunks(runs) : []), [runs]);
	const hunkCount = hunks.length;
	const conflicts = useMemo(
		() => new Set(diff?.conflictHunks[granularity]),
		[diff, granularity],
	);

	// Per-hunk review mode. When on, each change is individually accept/reject-able
	// (DiffHunksBody) and the primary button calls acceptHunks with the selection.
	// When off, the original whole-branch Accept (acceptBranch) / Reject path is
	// used. The selection seeds to every hunk without a conflict; a conflicting one
	// is accepted only when the owner turns it on.
	const [perHunk, setPerHunk] = useState(false);
	const [accepted, setAccepted] = useState<Set<number>>(new Set());

	// Re-seed the selection whenever the hunk set changes. `hunks` is
	// memoized on `runs` (→ `diff` + `granularity`), so its reference only changes
	// when the branch loads, the diff updates, or the granularity flips — exactly
	// when stale hunk indices must be dropped and the selection reset.
	useEffect(() => {
		setAccepted(
			new Set(hunks.map((h) => h.index).filter((i) => !conflicts.has(i))),
		);
	}, [hunks, conflicts]);

	const toggleHunk = useCallback((index: number) => {
		setAccepted((prev) => {
			const next = new Set(prev);
			if (next.has(index)) next.delete(index);
			else next.add(index);
			return next;
		});
	}, []);

	const acceptedCount = accepted.size;
	const allAccepted = hunkCount > 0 && acceptedCount === hunkCount;
	const nothingSelected = perHunk && acceptedCount === 0;

	const handlePrimaryAccept = useCallback(() => {
		if (!diff || nothingSelected) return;
		if (!perHunk || (allAccepted && !diff.hasConflicts)) {
			onAccept(diff.reviewed);
			return;
		}
		const acceptedHunks = [...accepted].sort((a, b) => a - b);
		onAcceptHunks(diff.reviewed, {
			granularity,
			acceptedHunks,
			acceptedConflicts: acceptedHunks.filter((i) => conflicts.has(i)),
		});
	}, [
		diff,
		nothingSelected,
		perHunk,
		allAccepted,
		conflicts,
		onAccept,
		onAcceptHunks,
		granularity,
		accepted,
	]);

	const conflictNotice = describeConflicts({
		count: conflicts.size,
		ownerEdited: diff?.hasConflicts ?? false,
		perHunk,
	});

	return (
		<div className="border-t border-[var(--color-line)]">
			<div className="flex shrink-0 items-center gap-[var(--space-2)] px-[var(--space-3)] py-1.5 text-[0.6875rem] text-[var(--color-ink-tertiary)]">
				<DiffRunsToggleInline
					granularity={granularity}
					layout={layout}
					perHunk={perHunk}
					wordsUnavailable={wordsUnavailable}
					onToggleGranularity={onToggleGranularity}
					onToggleLayout={onToggleLayout}
				/>
				{(hunkCount > 1 || conflicts.size > 0 || diff?.hasConflicts) && (
					<>
						<span aria-hidden>·</span>
						<button
							type="button"
							onClick={() => setPerHunk((v) => !v)}
							aria-pressed={perHunk}
							className="transition-colors hover:text-[var(--color-ink-primary)]"
						>
							{perHunk ? "Reviewing each change" : "Review each change"}
						</button>
					</>
				)}
			</div>

			{diff && !diff.mergeable && (
				<Alert variant="destructive">
					<AlertDescription>
						{diff.isTooLong
							? "The draft has changed too many times since these suggestions were written, so they can't be merged. Reject them and ask for a new review."
							: "The version these suggestions were written on is missing from this draft's history, so they can't be merged safely. Reject them and ask for a new review."}
					</AlertDescription>
				</Alert>
			)}
			{wordsUnavailable && chosenGranularity === "word" && (
				<Alert>
					<AlertDescription>
						There are too many changes to compare word by word, so this shows
						whole lines.
					</AlertDescription>
				</Alert>
			)}
			{conflictNotice && (
				<Alert>
					<AlertDescription>{conflictNotice}</AlertDescription>
				</Alert>
			)}

			<section
				aria-label="Suggested changes"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs keyboard focus
				tabIndex={0}
				className="max-h-[40vh] overflow-y-auto px-[var(--space-3)] py-[var(--space-2)] font-[family-name:var(--font-mono)] text-[0.75rem] leading-relaxed"
			>
				{!diff && error ? (
					<QueryFailed onRetry={retry}>The changes did not load.</QueryFailed>
				) : runs === null ? (
					<p className="text-[var(--color-ink-tertiary)]">Loading diff…</p>
				) : runs.length === 0 ? (
					<p className="text-[var(--color-ink-tertiary)]">No changes.</p>
				) : perHunk ? (
					<DiffHunksBody
						runs={runs}
						accepted={accepted}
						conflicts={diff?.hasConflicts ? conflicts : new Set()}
						onToggleHunk={toggleHunk}
					/>
				) : (
					<DiffRunsBody runs={runs} layout={layout} />
				)}
			</section>

			<div className="flex flex-col gap-[var(--space-1)] border-t border-[var(--color-line)] px-[var(--space-3)] py-[var(--space-2)]">
				{nothingSelected && (
					<p className="text-[0.6875rem] text-[var(--color-ink-tertiary)]">
						Select at least one change, or choose Reject.
					</p>
				)}
				<div className="flex shrink-0 items-center justify-end gap-[var(--space-2)]">
					{perHunk && (
						<span className="mr-auto text-[0.6875rem] text-[var(--color-ink-tertiary)]">
							{acceptedCount} of {hunkCount} accepted
						</span>
					)}
					<Button
						variant="ghost"
						size="sm"
						disabled={pending}
						onClick={onReject}
					>
						<X aria-hidden className="size-3.5" /> Reject
					</Button>
					<Button
						size="sm"
						disabled={
							pending ||
							!diff?.mergeable ||
							(!perHunk && diff.hasConflicts) ||
							nothingSelected
						}
						onClick={handlePrimaryAccept}
						title={
							nothingSelected
								? "Select at least one change, or choose Reject"
								: perHunk && !allAccepted
									? "Merge the accepted changes; discard the rest"
									: "Accept all changes"
						}
					>
						<Check aria-hidden className="size-3.5" />{" "}
						{perHunk && !allAccepted ? `Accept ${acceptedCount}` : "Accept all"}
					</Button>
				</div>
			</div>
		</div>
	);
}

function describeConflicts({
	count,
	ownerEdited,
	perHunk,
}: {
	count: number;
	ownerEdited: boolean;
	perHunk: boolean;
}): string | null {
	if (count === 0) {
		return ownerEdited && !perHunk
			? "These suggestions touch text you also edited. Review each change to accept them."
			: null;
	}
	if (!ownerEdited) {
		if (!perHunk) return null;
		return count === 1
			? "1 change needs your choice. Your version stays unless you accept the change."
			: `${count} changes need your choice. Your version stays unless you accept them.`;
	}
	const summary =
		count === 1
			? "1 change replaces text you also edited."
			: `${count} changes replace text you also edited.`;
	return perHunk
		? `${summary} Your version stays unless you accept ${count === 1 ? "the change" : "them"}.`
		: `${summary} Review each change to choose which version to keep.`;
}

type DiffRunsToggleInlineProps = {
	granularity: "word" | "line";
	layout: "inline" | "side-by-side";
	perHunk: boolean;
	wordsUnavailable: boolean;
	onToggleGranularity: () => void;
	onToggleLayout: () => void;
};

/**
 * The granularity/layout toggles, flattened so they can sit beside the
 * "Review each change" toggle in one row. Mirrors {@link DiffRunsToggle}'s
 * buttons; the layout toggle is hidden in per-hunk mode (the interactive renderer
 * is inline-only — side-by-side reorders runs into columns, which breaks per-hunk
 * controls).
 */
function DiffRunsToggleInline({
	granularity,
	layout,
	perHunk,
	wordsUnavailable,
	onToggleGranularity,
	onToggleLayout,
}: DiffRunsToggleInlineProps) {
	return (
		<>
			<button
				type="button"
				onClick={onToggleGranularity}
				disabled={wordsUnavailable}
				title={
					wordsUnavailable
						? "Too many changes to compare word by word"
						: undefined
				}
				className="transition-colors enabled:hover:text-[var(--color-ink-primary)] disabled:opacity-50"
			>
				{granularity === "word" ? "Word" : "Line"} diff
			</button>
			{!perHunk && (
				<>
					<span aria-hidden>·</span>
					<button
						type="button"
						onClick={onToggleLayout}
						className="transition-colors hover:text-[var(--color-ink-primary)]"
					>
						{layout === "inline" ? "Inline" : "Side by side"}
					</button>
				</>
			)}
		</>
	);
}
