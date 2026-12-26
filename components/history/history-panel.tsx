"use client";

import { useMutation } from "convex/react";
import { GitBranch, History } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { QueryFailed } from "@/components/query-failed";
import {
	DiffRunsBody,
	DiffRunsToggle,
} from "@/components/review/diff-runs-view";
import { ReviewSurface } from "@/components/review/review-surface";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { diffRuns, withoutUnchangedFrontmatter } from "@/lib/history/diff";
import { isSuggestionOrigin } from "@/lib/history/origin";
import { saveVersion } from "@/lib/history/save-version";
import type { HistoryNode } from "@/lib/history/use-document-history";
import { useLiveQuery } from "@/lib/live-query/use-live-query";
import { useStudioSettingsContext } from "@/lib/studio/settings-context";
import { askConfirm, askText } from "@/lib/ui/ask";
import { toast } from "@/lib/ui/toast";
import { cn } from "@/lib/utils";
import { useDocumentHistoryFor } from "@/lib/workspace/workspace-context";

import { centreIn, EditsList, formatTime } from "./edits-list";

export type HistoryView = "tree" | "versions";

type HistoryPanelProps = {
	documentId: Id<"documents">;
	view: HistoryView;
	onViewChange: (view: HistoryView) => void;
	compareWith?: string;
};

type Version = {
	_id: Id<"versions">;
	nodeId: string;
	label: string;
	kind: "auto" | "manual";
	createdAt: number;
};

function isInOpenBranch(
	nodeId: string,
	branches: { headNodeId: string }[],
	nodes: HistoryNode[],
): boolean {
	const byId = new Map(nodes.map((node) => [node.nodeId, node]));
	return branches.some(({ headNodeId }) => {
		let node = byId.get(headNodeId);
		const origin = node?.origin;
		while (node && node.origin === origin && isSuggestionOrigin(origin)) {
			if (node.nodeId === nodeId) return true;
			node = byId.get(node.parentNodeId ?? "");
		}
		return false;
	});
}

function showFirstChange(comparison: HTMLElement | null): void {
	centreIn(comparison, "ins, del");
}

export function HistoryPanel({
	documentId,
	view,
	onViewChange,
	compareWith,
}: HistoryPanelProps) {
	const history = useDocumentHistoryFor(documentId);
	const {
		diffGranularity,
		diffLayout,
		toggleDiffGranularity,
		toggleDiffLayout,
	} = useStudioSettingsContext();
	const versionList = useLiveQuery(api.versions.list, { documentId });
	const versions: Version[] | undefined = versionList.data;
	const removeVersion = useMutation(api.versions.remove);
	const renameVersion = useMutation(api.versions.rename);

	const [preview, setPreview] = useState<string | null>(null);
	const [shownInTree, setSuggestionId] = useState<string | null>(null);
	const suggestionId = view === "tree" ? shownInTree : null;
	const [isReviewing, setIsReviewing] = useState(false);
	const branchList = useLiveQuery(
		api.review.listOpenBranches,
		suggestionId ? { documentId } : "skip",
	);
	const { data: openBranches } = branchList;
	const currentNodeId = history?.currentNodeId;
	const [compareSel, setCompareSel] = useState<string[]>(() =>
		compareWith && currentNodeId ? [compareWith, currentNodeId] : [],
	);
	const [compare, setCompare] = useState<[string, string] | null>(() =>
		compareWith && currentNodeId ? [compareWith, currentNodeId] : null,
	);

	const taggedByNode = useMemo(() => {
		const map = new Map<string, Version[]>();
		for (const v of versions ?? []) {
			const list = map.get(v.nodeId) ?? [];
			list.push(v);
			map.set(v.nodeId, list);
		}
		return map;
	}, [versions]);

	const suggestionText = suggestionId && history?.materializeAt(suggestionId);
	const nodes = history?.nodes;
	const isWaiting = useMemo(
		() =>
			suggestionId !== null &&
			isInOpenBranch(suggestionId, openBranches ?? [], nodes ?? []),
		[suggestionId, openBranches, nodes],
	);

	const isUnchecked = !isWaiting && branchList.error !== null;
	const isSettled = openBranches !== undefined && !isWaiting && !isUnchecked;

	const compareTexts = useMemo(() => {
		if (!compare || !history) return null;
		const a = history.materializeAt(compare[0]);
		const b = history.materializeAt(compare[1]);
		if (a == null || b == null) return null;
		return { a, b };
	}, [compare, history]);

	const compareDiff = useMemo(() => {
		if (!compareTexts) return null;
		return withoutUnchangedFrontmatter(
			diffRuns(compareTexts.a, compareTexts.b, diffGranularity),
		);
	}, [compareTexts, diffGranularity]);

	const handleTagCurrent = useCallback(() => {
		if (!history) return;
		void saveVersion(history);
	}, [history]);

	const listRef = useRef<HTMLDivElement>(null);

	const deleteVersion = useCallback(
		async (version: Version) => {
			const sure = await askConfirm({
				title: `Delete the version “${version.label}”?`,
				description:
					"This removes the version from the list. The document does not change.",
				confirm: "Delete version",
			});
			if (!sure) return;
			removeVersion({ documentId, versionId: version._id }).then(
				() => listRef.current?.focus(),
				() => toast("The version was not deleted. Try again.", "error"),
			);
		},
		[documentId, removeVersion],
	);

	const setCompareSelection = useCallback((nodeId: string) => {
		setSuggestionId(null);
		setCompareSel((prev) => {
			const next = prev.includes(nodeId)
				? prev.filter((id) => id !== nodeId)
				: [...prev, nodeId].slice(-2);
			if (next.length === 2) {
				setCompare([next[0] as string, next[1] as string]);
			} else {
				setCompare(null);
			}
			return next;
		});
	}, []);

	if (!history) {
		return (
			<p className="px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
				Loading…
			</p>
		);
	}

	return (
		<div className="flex h-full flex-col">
			<div className="flex shrink-0 px-[var(--space-3)] pt-[var(--space-3)]">
				<div className="flex items-center gap-[var(--space-1)] rounded-[var(--radius-md)] border border-[var(--color-line)] p-0.5">
					<button
						type="button"
						aria-pressed={view === "tree"}
						onClick={() => onViewChange("tree")}
						className={cn(
							"flex items-center gap-1.5 rounded-[var(--radius-sm)] px-[var(--space-2)] py-1 text-[length:var(--text-ui-sm)] transition-colors",
							view === "tree"
								? "bg-[var(--color-accent-wash)] text-[var(--color-ink-primary)]"
								: "text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink-secondary)]",
						)}
					>
						<GitBranch aria-hidden className="size-3.5" /> All edits
					</button>
					<button
						type="button"
						aria-pressed={view === "versions"}
						onClick={() => onViewChange("versions")}
						className={cn(
							"flex items-center gap-1.5 rounded-[var(--radius-sm)] px-[var(--space-2)] py-1 text-[length:var(--text-ui-sm)] transition-colors",
							view === "versions"
								? "bg-[var(--color-accent-wash)] text-[var(--color-ink-primary)]"
								: "text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink-secondary)]",
						)}
					>
						<History aria-hidden className="size-3.5" /> Versions
					</button>
				</div>
			</div>

			<div
				ref={listRef}
				tabIndex={-1}
				className="min-h-0 flex-1 overflow-y-auto px-[var(--space-2)] py-[var(--space-2)] outline-none"
			>
				{view === "tree" ? (
					<EditsList
						key={history.currentNodeId === null ? "opening" : "open"}
						history={history}
						labelsByNode={taggedByNode}
						comparedIds={compareSel}
						shownSuggestionId={suggestionId}
						onPreview={setPreview}
						onShowSuggestion={setSuggestionId}
						onCompare={setCompareSelection}
					/>
				) : (
					<div className="flex flex-col gap-[var(--space-2)]">
						<button
							type="button"
							onClick={handleTagCurrent}
							className="mx-[var(--space-1)] rounded-[var(--radius-md)] border border-[var(--color-accent-muted)] bg-[var(--color-accent-wash)] px-[var(--space-3)] py-1.5 text-[length:var(--text-ui-sm)] text-[var(--color-ink-primary)] transition-colors hover:border-[var(--color-accent)]"
						>
							Save a version
						</button>
						<p className="px-[var(--space-2)] text-[0.6875rem] text-[var(--color-ink-tertiary)]">
							Restoring keeps every later edit, so you can always go back.
						</p>
						<ul className="flex flex-col">
							{(versions ?? []).map((v) => {
								const selected = compareSel.includes(v.nodeId);
								return (
									<li
										key={v._id}
										className="recto-item group flex flex-col gap-1 px-[var(--space-2)] py-[var(--space-2)]"
										onMouseEnter={() =>
											setPreview(history.materializeAt(v.nodeId))
										}
										onFocus={() => setPreview(history.materializeAt(v.nodeId))}
									>
										<div className="flex items-center gap-[var(--space-2)]">
											<span className="min-w-0 flex-1 truncate text-[length:var(--text-ui-sm)] text-[var(--color-ink-primary)]">
												{v.label}
											</span>
											{v.kind === "auto" && (
												<span className="shrink-0 text-[0.6875rem] text-[var(--color-ink-tertiary)]">
													Automatic
												</span>
											)}
											<span className="shrink-0 text-[0.6875rem] text-[var(--color-ink-tertiary)]">
												{formatTime(v.createdAt)}
											</span>
										</div>
										<div className="flex items-center gap-[var(--space-3)] text-[0.6875rem] text-[var(--color-ink-tertiary)] [&>button]:min-h-6">
											<button
												type="button"
												onClick={() => history.restoreVersion(v.nodeId)}
												className="transition-colors hover:text-[var(--color-accent-2)]"
											>
												Restore
											</button>
											<button
												type="button"
												onClick={() => setCompareSelection(v.nodeId)}
												className={cn(
													"transition-colors hover:text-[var(--color-ink-primary)]",
													selected && "text-[var(--color-accent)]",
												)}
											>
												{selected ? "Comparing" : "Compare"}
											</button>
											{v.kind === "manual" && (
												<button
													type="button"
													onClick={() => {
														void askText({
															title: "Rename version",
															label: "Version name",
															initial: v.label,
															confirm: "Rename",
														})
															.then((label) => {
																if (label)
																	return renameVersion({
																		documentId,
																		versionId: v._id,
																		label,
																	});
															})
															.catch(() =>
																toast(
																	"The version was not renamed. Try again.",
																	"error",
																),
															);
													}}
													className="transition-colors hover:text-[var(--color-ink-primary)]"
												>
													Rename
												</button>
											)}
											<button
												type="button"
												onClick={() => void deleteVersion(v)}
												className="transition-colors hover:text-[var(--color-danger)]"
											>
												Delete
											</button>
										</div>
									</li>
								);
							})}
							{!versions?.length && versionList.error && (
								<li>
									<QueryFailed onRetry={versionList.retry}>
										The versions did not load.
									</QueryFailed>
								</li>
							)}
							{versions === undefined && !versionList.error && (
								<li className="px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
									Loading…
								</li>
							)}
							{versions?.length === 0 && !versionList.error && (
								<li className="px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
									No versions yet. Save one before a big change.
								</li>
							)}
						</ul>
					</div>
				)}
			</div>

			{suggestionText != null ? (
				<div className="flex max-h-[40%] shrink-0 flex-col border-t border-[var(--color-line)] bg-[var(--color-bg-app)]">
					<div className="flex shrink-0 items-center justify-between gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]">
						<p role="status">
							{isSettled
								? "This suggestion was already accepted or rejected."
								: "Suggestion"}
						</p>
						{!isSettled && (
							<Button
								variant="outline"
								size="sm"
								disabled={!isWaiting}
								onClick={() => setIsReviewing(true)}
							>
								Review suggestions
							</Button>
						)}
					</div>
					{isUnchecked && (
						<div className="px-[var(--space-3)] pb-[var(--space-2)]">
							<QueryFailed onRetry={branchList.retry}>
								Recto could not check if this suggestion is still open.
							</QueryFailed>
						</div>
					)}
					<section
						aria-label="Suggested text"
						// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs keyboard focus
						tabIndex={0}
						className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap px-[var(--space-3)] pb-[var(--space-2)] font-[family-name:var(--font-mono)] text-[0.75rem] text-[var(--color-ink-tertiary)]"
					>
						{suggestionText || "(empty)"}
					</section>
				</div>
			) : compareDiff ? (
				<div className="flex max-h-[40%] shrink-0 flex-col border-t border-[var(--color-line)] bg-[var(--color-bg-app)]">
					<DiffRunsToggle
						granularity={diffGranularity}
						layout={diffLayout}
						onToggleGranularity={toggleDiffGranularity}
						onToggleLayout={toggleDiffLayout}
					/>
					<section
						key={compare?.join()}
						ref={showFirstChange}
						aria-label="Comparison"
						// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs keyboard focus
						tabIndex={0}
						className="min-h-0 flex-1 overflow-y-auto px-[var(--space-3)] py-[var(--space-2)] font-[family-name:var(--font-mono)] text-[0.75rem] leading-relaxed"
					>
						<DiffRunsBody runs={compareDiff} layout={diffLayout} />
					</section>
				</div>
			) : preview != null ? (
				<section
					aria-label="Version text"
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs keyboard focus
					tabIndex={0}
					className="h-[28%] shrink-0 overflow-y-auto border-t border-[var(--color-line)] bg-[var(--color-bg-app)] px-[var(--space-3)] py-[var(--space-2)] font-[family-name:var(--font-mono)] text-[0.75rem] text-[var(--color-ink-tertiary)]"
				>
					<div className="whitespace-pre-wrap">
						{preview.slice(0, 500) || "(empty)"}
						{preview.length > 500 ? "…" : ""}
					</div>
				</section>
			) : view === "tree" || versions?.length ? (
				<p className="h-[28%] shrink-0 border-t border-[var(--color-line)] bg-[var(--color-bg-app)] px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
					{view === "tree"
						? "The text of an edit shows here."
						: "The text of a version shows here."}
				</p>
			) : null}
			{suggestionId !== null &&
				createPortal(
					<ReviewSurface
						documentId={documentId}
						open={isReviewing}
						onClose={() => setIsReviewing(false)}
						returnFocusTo={listRef}
					/>,
					document.body,
				)}
		</div>
	);
}
