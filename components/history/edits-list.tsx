"use client";

import { ArrowLeftRight, Check } from "lucide-react";
import {
	type FocusEvent,
	type KeyboardEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";

import { nodeLabel } from "@/lib/history/diff";
import { flattenTree } from "@/lib/history/materialize";
import { isSuggestionOrigin } from "@/lib/history/origin";
import type { HistoryController } from "@/lib/history/use-document-history";
import { cn } from "@/lib/utils";

const ROWS_BEYOND_VIEW = 12;
const ROWS_BEFORE_MEASURE = 40;

export function formatTime(ms: number): string {
	const d = new Date(ms);
	const today = new Date();
	const sameDay = d.toDateString() === today.toDateString();
	return sameDay
		? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
		: d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function centreIn(box: HTMLElement | null, selector: string): void {
	const target = box?.querySelector(selector);
	if (!box || !target) return;
	const { top, height } = box.getBoundingClientRect();
	const at = target.getBoundingClientRect();
	box.scrollTop += at.top + at.height / 2 - (top + height / 2);
}

function keepRowInView(box: HTMLElement, heightBefore: number): void {
	const row =
		box.querySelector("li:focus-within") ??
		box.querySelector("li:has([aria-pressed=true]:not([data-compare]))");
	if (!row) return;
	const boxTop = box.getBoundingClientRect().top;
	const { top, bottom } = row.getBoundingClientRect();
	const wasInView = top >= boxTop - 1 && bottom <= boxTop + heightBefore + 1;
	const hidden = bottom - boxTop - box.clientHeight;
	if (wasInView && hidden > 0) box.scrollTop += hidden;
}

type EditsListProps = {
	history: HistoryController;
	labelsByNode: ReadonlyMap<string, { label: string }[]>;
	comparedIds: string[];
	shownSuggestionId: string | null;
	onPreview: (text: string | null) => void;
	onShowSuggestion: (nodeId: string | null) => void;
	onCompare: (nodeId: string) => void;
};

export function EditsList({
	history,
	labelsByNode,
	comparedIds,
	shownSuggestionId,
	onPreview,
	onShowSuggestion,
	onCompare,
}: EditsListProps) {
	const { nodes, currentNodeId } = history;
	const rows = useMemo(() => flattenTree(nodes), [nodes]);
	const listRef = useRef<HTMLUListElement>(null);
	const [focusedId, setFocusedId] = useState<string | null>(null);
	const [view, setView] = useState(() => {
		const current = rows.findIndex(({ node }) => node.nodeId === currentNodeId);
		return {
			start: current - ROWS_BEFORE_MEASURE,
			end: current + ROWS_BEFORE_MEASURE,
		};
	});

	useLayoutEffect(() => {
		centreIn(listRef.current?.parentElement ?? null, "[aria-current]");
	}, []);

	const rowCount = rows.length;
	useLayoutEffect(() => {
		const list = listRef.current;
		const box = list?.parentElement;
		if (!list || !box) return;
		const measure = () => {
			const { top, height } = list.getBoundingClientRect();
			const rowHeight = height / rowCount;
			if (!rowHeight) return;
			const above = box.getBoundingClientRect().top - top;
			const start = Math.floor(above / rowHeight) - ROWS_BEYOND_VIEW;
			const end =
				Math.ceil((above + box.clientHeight) / rowHeight) + ROWS_BEYOND_VIEW;
			setView((view) =>
				view.start === start && view.end === end ? view : { start, end },
			);
		};
		measure();
		let boxHeight = box.clientHeight;
		const resizes = new ResizeObserver(() => {
			if (box.clientHeight < boxHeight) keepRowInView(box, boxHeight);
			boxHeight = box.clientHeight;
			measure();
		});
		resizes.observe(box);
		resizes.observe(list);
		box.addEventListener("scroll", measure, { passive: true });
		return () => {
			resizes.disconnect();
			box.removeEventListener("scroll", measure);
		};
	}, [rowCount]);

	const focusedIndex = useMemo(
		() =>
			focusedId === null
				? -1
				: rows.findIndex(({ node }) => node.nodeId === focusedId),
		[rows, focusedId],
	);
	const drawn = new Set<number>();
	const draw = (start: number, end: number) => {
		for (let i = Math.max(0, start); i < Math.min(rowCount, end); i++) {
			drawn.add(i);
		}
	};
	draw(view.start, view.end);
	if (focusedIndex !== -1) draw(focusedIndex - 1, focusedIndex + 2);

	const forgetFocus = (event: FocusEvent<HTMLUListElement>) => {
		const isWindowInactive = document.activeElement === event.target;
		if (isWindowInactive || event.currentTarget.contains(event.relatedTarget)) {
			return;
		}
		setFocusedId(null);
	};

	const moveFocus = (event: KeyboardEvent<HTMLUListElement>) => {
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
			return;
		}
		const targets = new Map([
			["ArrowDown", focusedIndex + 1],
			["ArrowUp", focusedIndex - 1],
			["Home", 0],
			["End", rowCount - 1],
		]);
		const index = targets.get(event.key);
		if (index === undefined || focusedIndex === -1) return;
		event.preventDefault();
		const row = rows[index];
		if (!row) return;
		const isComparing =
			event.target instanceof Element && event.target.closest("[data-compare]");
		const column = isComparing ? "[data-compare]" : "";
		flushSync(() => setFocusedId(row.node.nodeId));
		listRef.current
			?.querySelector<HTMLElement>(
				`[aria-posinset="${index + 1}"] button${column}`,
			)
			?.focus();
	};

	return (
		<ul
			ref={listRef}
			className="relative text-[length:var(--text-ui-sm)] [--row-height:calc(1lh+0.75rem)]"
			style={{ height: `calc(${rowCount} * var(--row-height))` }}
			onBlur={forgetFocus}
			onKeyDown={moveFocus}
		>
			{[...drawn]
				.sort((a, b) => a - b)
				.map((index) => {
					const row = rows[index];
					if (!row) return null;
					const { node, depth } = row;
					const isCurrent = node.nodeId === currentNodeId;
					const [newestTag, ...olderTags] = labelsByNode.get(node.nodeId) ?? [];
					const compareSelected = comparedIds.includes(node.nodeId);
					const isSuggestion = isSuggestionOrigin(node.origin);
					const isShown = shownSuggestionId === node.nodeId;
					const quietInk = isShown
						? "text-[var(--color-ink-secondary)]"
						: "text-[var(--color-ink-tertiary)]";
					return (
						<li
							key={node.nodeId}
							aria-posinset={index + 1}
							aria-setsize={rowCount}
							className="recto-item absolute inset-x-0 flex h-[var(--row-height)] items-center"
							style={{ top: `calc(${index} * var(--row-height))` }}
							onFocus={() => setFocusedId(node.nodeId)}
						>
							<button
								type="button"
								style={{ paddingInlineStart: `${depth * 16 + 8}px` }}
								onMouseEnter={() =>
									onPreview(history.materializeAt(node.nodeId))
								}
								onFocus={() => onPreview(history.materializeAt(node.nodeId))}
								onClick={() => {
									if (isSuggestion) {
										onShowSuggestion(isShown ? null : node.nodeId);
										return;
									}
									onShowSuggestion(null);
									history.navigateTo(node.nodeId);
								}}
								aria-current={isCurrent || undefined}
								aria-pressed={isSuggestion ? isShown : undefined}
								className={cn(
									"flex h-full min-w-0 flex-1 items-center gap-[var(--space-2)] px-[var(--space-2)] text-left",
									isShown &&
										"rounded-[var(--radius-sm)] bg-[var(--color-accent-wash)]",
								)}
							>
								<span
									aria-hidden
									className={cn(
										"size-2 shrink-0 rounded-full border",
										isCurrent
											? "border-[var(--color-accent)] bg-[var(--color-accent)]"
											: "border-[var(--color-line-strong)] bg-transparent",
									)}
								/>
								<span
									className={cn(
										"min-w-0 flex-1 truncate",
										isCurrent
											? "text-[var(--color-ink-primary)]"
											: "text-[var(--color-ink-secondary)]",
									)}
								>
									{nodeLabel(node.patch, node.parentNodeId, node.origin)}
								</span>
								{isSuggestion && (
									<span className={cn("shrink-0 text-[0.6875rem]", quietInk)}>
										Suggestion
									</span>
								)}
								{newestTag && (
									<span
										className={cn(
											"max-w-1/2 shrink-0 truncate rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--color-accent-2)]",
											!isShown && "bg-[var(--color-accent-wash)]",
										)}
									>
										{newestTag.label}
									</span>
								)}
								{olderTags.length > 0 && (
									<span
										title={olderTags.map((t) => t.label).join(", ")}
										className="shrink-0 text-[0.6875rem] text-[var(--color-accent-2)]"
									>
										<span aria-hidden>+{olderTags.length}</span>
										<span className="sr-only">
											{olderTags.map((t) => t.label).join(", ")}
										</span>
									</span>
								)}
								<span className={cn("shrink-0", quietInk)}>
									{formatTime(node.createdAt)}
								</span>
							</button>
							<button
								type="button"
								data-compare
								onClick={() => onCompare(node.nodeId)}
								className={cn(
									"flex size-6 shrink-0 items-center justify-center transition-colors",
									compareSelected
										? "text-[var(--color-accent)]"
										: "text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink-primary)]",
								)}
								aria-label="Select for compare"
								aria-pressed={compareSelected}
							>
								{compareSelected ? (
									<Check aria-hidden className="size-3.5" />
								) : (
									<ArrowLeftRight aria-hidden className="size-3.5" />
								)}
							</button>
						</li>
					);
				})}
		</ul>
	);
}
