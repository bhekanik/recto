"use client";

import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";

import { EDITOR_CHANGE_EVENT } from "@/lib/events";
import { dispatchFocusEditor } from "@/lib/keyboard/app-shortcuts";
import type { Mode } from "@/lib/modes/types";
import type { LabReview } from "@/lib/writing/lab";
import {
	CONNECTOR_Y,
	layoutMargin,
	MARGIN_CONNECTOR,
	MARGIN_EDGE,
	MAX_MARGIN_WIDTH,
	type MarginNoteInput,
	type MarginPlacement,
	MIN_GUTTER,
} from "@/lib/writing/margin-layout";
import { currentStop, metaphorStops } from "@/lib/writing/metaphors";
import {
	type MetaphorLab,
	MetaphorSidenote,
	MetaphorStopCard,
	MetaphorSummaryCard,
	MetaphorWalk,
} from "./metaphor-walk";

const TOP_PAD = 16;
const BOTTOM_PAD = 16;
const SUMMARY_GAP = 14;
const VIEWPORT_BUFFER = 140;
const FALLBACK_SIDENOTE_HEIGHT = 76;
const FALLBACK_COMPACT_HEIGHT = 28;
const FALLBACK_OPEN_HEIGHT = 300;

type MarginGeometry =
	| {
			mode: "margin";
			left: number;
			width: number;
			paneHeight: number;
			placements: Record<number, MarginPlacement>;
			openOffscreen: boolean;
	  }
	| { mode: "sheet" };

function firstVisibleRect(element: Element): DOMRect | null {
	const rects = element.getClientRects();
	for (let i = 0; i < rects.length; i++) {
		const rect = rects[i];
		if (rect && (rect.width > 0 || rect.height > 0)) return rect;
	}
	const box = element.getBoundingClientRect();
	return box.width > 0 || box.height > 0 ? box : null;
}

function findColumnAndScroller(
	pane: HTMLElement,
	mode: Mode,
): { column: HTMLElement | null; scroller: HTMLElement | null } {
	if (mode === "rich") {
		return {
			column: pane.querySelector<HTMLElement>(".recto-rich-pane .ProseMirror"),
			scroller: pane.querySelector<HTMLElement>(".recto-rich-pane"),
		};
	}
	if (mode === "raw" || mode === "vim") {
		return {
			column: pane.querySelector<HTMLElement>(".codemirror .cm-editor"),
			scroller: pane.querySelector<HTMLElement>(".codemirror .cm-scroller"),
		};
	}
	return { column: null, scroller: null };
}

function MarginConnector({
	elbow,
	active,
	offscreen,
}: {
	elbow: number;
	active: boolean;
	offscreen: boolean;
}) {
	if (offscreen) return null;
	const yCard = CONNECTOR_Y;
	const yAnchor = CONNECTOR_Y - elbow;
	const top = Math.min(yCard, yAnchor) - 4;
	const height = Math.abs(yCard - yAnchor) + 8;
	const startY = yAnchor - top;
	const endY = yCard - top;
	const midX = Math.round(MARGIN_CONNECTOR / 2);
	const path =
		Math.abs(startY - endY) < 1.5
			? `M 2 ${endY} H ${MARGIN_CONNECTOR}`
			: `M 2 ${startY} H ${midX} V ${endY} H ${MARGIN_CONNECTOR}`;

	return (
		<svg
			aria-hidden="true"
			width={MARGIN_CONNECTOR}
			height={height}
			viewBox={`0 0 ${MARGIN_CONNECTOR} ${height}`}
			className="pointer-events-none absolute overflow-visible"
			style={{
				left: -MARGIN_CONNECTOR,
				top,
			}}
		>
			<path
				d={path}
				fill="none"
				stroke={active ? "var(--color-accent-2)" : "var(--color-line-strong)"}
				strokeWidth={active ? 1.5 : 1}
				strokeLinecap="round"
				strokeLinejoin="round"
				opacity={active ? 0.9 : 0.65}
			/>
			{active && (
				<circle cx={2} cy={startY} r={2.5} fill="var(--color-accent-2)" />
			)}
		</svg>
	);
}

type MetaphorMarginProps = {
	lab: MetaphorLab;
	review: LabReview;
	activePaneId: string | null;
	activeDocId: string | null;
	activeMode: Mode;
};

export function MetaphorMargin({
	lab: controller,
	review,
	activePaneId,
	activeDocId,
	activeMode,
}: MetaphorMarginProps) {
	const lab: MetaphorLab = useMemo(
		() => ({
			...controller,
			dismissReview: () => {
				controller.dismissReview();
				dispatchFocusEditor();
			},
		}),
		[controller],
	);

	const stops = useMemo(() => metaphorStops(review), [review]);
	const openStop = currentStop(review);
	const openGroup = openStop?.group ?? null;

	const [paneEl, setPaneEl] = useState<HTMLElement | null>(null);
	const [geometry, setGeometry] = useState<MarginGeometry>({ mode: "sheet" });
	const lastGeometryKey = useRef("");
	const lastOpenSide = useRef<"above" | "below">("above");
	const summaryNodeRef = useRef<HTMLDivElement | null>(null);
	const noteNodes = useRef(new Map<number, HTMLElement>());
	const sizeObserverRef = useRef<ResizeObserver | null>(null);
	const frameRef = useRef(0);

	useLayoutEffect(() => {
		if (!activePaneId) {
			setPaneEl(null);
			return;
		}
		const selector = `[data-pane-id="${CSS.escape(activePaneId)}"]`;
		setPaneEl(document.querySelector<HTMLElement>(selector));
	}, [activePaneId]);

	const measure = useCallback(() => {
		if (!paneEl?.isConnected || activeMode === "preview") {
			if (lastGeometryKey.current !== "sheet") {
				lastGeometryKey.current = "sheet";
				setGeometry({ mode: "sheet" });
			}
			return;
		}
		const { column } = findColumnAndScroller(paneEl, activeMode);
		if (!column) {
			if (lastGeometryKey.current !== "sheet") {
				lastGeometryKey.current = "sheet";
				setGeometry({ mode: "sheet" });
			}
			return;
		}

		const paneRect = paneEl.getBoundingClientRect();
		const sheet = paneEl.closest("main[data-sheet]")
			? column.closest<HTMLElement>(".recto-editor-body")
			: null;
		const edgeRect = (sheet ?? column).getBoundingClientRect();
		const gutter = paneRect.right - edgeRect.right;
		if (gutter < MIN_GUTTER || paneRect.height < 220) {
			if (lastGeometryKey.current !== "sheet") {
				lastGeometryKey.current = "sheet";
				setGeometry({ mode: "sheet" });
			}
			return;
		}

		const left = Math.round(edgeRect.right - paneRect.left + MARGIN_CONNECTOR);
		const width = Math.round(
			Math.min(MAX_MARGIN_WIDTH, gutter - MARGIN_CONNECTOR - MARGIN_EDGE),
		);
		const summaryHeight =
			openGroup === null && summaryNodeRef.current
				? summaryNodeRef.current.offsetHeight + SUMMARY_GAP
				: 0;
		const minTop = TOP_PAD + summaryHeight;
		const maxBottom = Math.max(minTop + 120, paneRect.height - BOTTOM_PAD);

		const notes: MarginNoteInput[] = [];
		let openOffscreen = false;

		for (const stop of stops) {
			const markEl = paneEl.querySelector(
				`[data-metaphor-group="${stop.group}"]`,
			);
			const rect = markEl ? firstVisibleRect(markEl) : null;
			const isOpen = stop.group === openGroup;

			if (rect) {
				const anchor = rect.top - paneRect.top + rect.height / 2;
				if (isOpen) {
					if (anchor < 0) {
						lastOpenSide.current = "above";
						openOffscreen = true;
					} else if (anchor > paneRect.height) {
						lastOpenSide.current = "below";
						openOffscreen = true;
					}
				} else if (
					anchor < -VIEWPORT_BUFFER ||
					anchor > paneRect.height + VIEWPORT_BUFFER
				) {
					continue;
				}
				const node = noteNodes.current.get(stop.group);
				const measuredHeight = node?.offsetHeight || 0;
				notes.push({
					id: stop.group,
					anchor,
					height:
						measuredHeight > 0
							? measuredHeight
							: isOpen
								? FALLBACK_OPEN_HEIGHT
								: FALLBACK_SIDENOTE_HEIGHT,
					compactHeight: FALLBACK_COMPACT_HEIGHT,
				});
			} else if (isOpen) {
				openOffscreen = true;
				const node = noteNodes.current.get(stop.group);
				const measuredHeight = node?.offsetHeight || FALLBACK_OPEN_HEIGHT;
				notes.push({
					id: stop.group,
					anchor:
						lastOpenSide.current === "below"
							? maxBottom - measuredHeight + CONNECTOR_Y
							: minTop + CONNECTOR_Y,
					height: measuredHeight,
					compactHeight: FALLBACK_COMPACT_HEIGHT,
				});
			}
		}

		const placed = layoutMargin(notes, {
			openId: openGroup,
			minTop,
			maxBottom,
		});
		const placements: Record<number, MarginPlacement> = {};
		for (const item of placed) {
			placements[item.id] = {
				...item,
				top: Math.round(item.top),
				anchor: Math.round(item.anchor),
				elbow: Math.round(item.elbow),
			};
		}

		const next: MarginGeometry = {
			mode: "margin",
			left,
			width,
			paneHeight: Math.round(paneRect.height),
			placements,
			openOffscreen,
		};
		const key = JSON.stringify(next);
		if (key !== lastGeometryKey.current) {
			lastGeometryKey.current = key;
			setGeometry(next);
		}
	}, [paneEl, activeMode, stops, openGroup]);

	const schedule = useCallback(() => {
		if (frameRef.current) return;
		frameRef.current = requestAnimationFrame(() => {
			frameRef.current = 0;
			measure();
		});
	}, [measure]);

	useLayoutEffect(() => {
		measure();
		const followUp = requestAnimationFrame(measure);
		return () => cancelAnimationFrame(followUp);
	}, [measure]);

	useEffect(() => {
		if (!paneEl) return;
		const { column, scroller } = findColumnAndScroller(paneEl, activeMode);
		const observer = new ResizeObserver(schedule);
		sizeObserverRef.current = observer;
		observer.observe(paneEl);
		if (column) observer.observe(column);
		if (summaryNodeRef.current) observer.observe(summaryNodeRef.current);
		for (const node of noteNodes.current.values()) observer.observe(node);

		scroller?.addEventListener("scroll", schedule, { passive: true });
		window.addEventListener("resize", schedule);

		const onEditorChange = (event: Event) => {
			const detail = (event as CustomEvent<{ documentId: string }>).detail;
			if (!activeDocId || detail?.documentId === activeDocId) schedule();
		};
		window.addEventListener(EDITOR_CHANGE_EVENT, onEditorChange);

		let disposed = false;
		document.fonts?.ready.then(() => {
			if (!disposed) schedule();
		});

		return () => {
			disposed = true;
			cancelAnimationFrame(frameRef.current);
			frameRef.current = 0;
			observer.disconnect();
			sizeObserverRef.current = null;
			scroller?.removeEventListener("scroll", schedule);
			window.removeEventListener("resize", schedule);
			window.removeEventListener(EDITOR_CHANGE_EVENT, onEditorChange);
		};
	}, [paneEl, activeMode, activeDocId, schedule]);

	const setSummaryRef = useCallback((el: HTMLDivElement | null) => {
		const prev = summaryNodeRef.current;
		if (prev && prev !== el) sizeObserverRef.current?.unobserve(prev);
		summaryNodeRef.current = el;
		if (el) sizeObserverRef.current?.observe(el);
	}, []);

	const setNoteRef = useCallback(
		(group: number) => (el: HTMLElement | null) => {
			const prev = noteNodes.current.get(group);
			if (prev && prev !== el) sizeObserverRef.current?.unobserve(prev);
			if (el) {
				noteNodes.current.set(group, el);
				sizeObserverRef.current?.observe(el);
			} else {
				noteNodes.current.delete(group);
			}
		},
		[],
	);

	if (geometry.mode === "sheet") {
		const sheet = (
			<aside
				aria-label="Metaphors"
				className={
					paneEl
						? "pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center px-[var(--space-3)] pb-[var(--space-3)]"
						: "flex justify-center border-t border-[var(--color-line)] bg-[var(--color-bg-app)]/80 px-[var(--space-4)] py-[var(--space-3)]"
				}
			>
				<div className="pointer-events-auto max-h-[55vh] w-full max-w-[30rem] overflow-y-auto overscroll-contain">
					<MetaphorWalk lab={lab} review={review} />
				</div>
			</aside>
		);
		return paneEl ? createPortal(sheet, paneEl) : sheet;
	}

	const maxCardHeight = Math.max(
		200,
		geometry.paneHeight - TOP_PAD - BOTTOM_PAD,
	);

	const marginLayer = (
		<aside
			aria-label="Metaphors"
			className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
		>
			{openStop === null && (
				<div
					ref={setSummaryRef}
					className="pointer-events-auto absolute"
					style={{
						top: TOP_PAD,
						left: geometry.left,
						width: geometry.width,
					}}
				>
					<MetaphorSummaryCard lab={lab} review={review} inMargin />
				</div>
			)}

			{stops.map((stop, index) => {
				const placement = geometry.placements[stop.group];
				if (!placement) return null;
				const isOpen = openStop?.group === stop.group;
				return (
					<div
						key={stop.group}
						ref={setNoteRef(stop.group)}
						className="pointer-events-auto absolute"
						style={{
							top: 0,
							left: geometry.left,
							width: geometry.width,
							transform: `translate3d(0, ${placement.top}px, 0)`,
							zIndex: isOpen ? 2 : 1,
						}}
					>
						<MarginConnector
							elbow={placement.elbow}
							active={isOpen}
							offscreen={isOpen && geometry.openOffscreen}
						/>
						{isOpen ? (
							<div
								className="overflow-y-auto overscroll-contain"
								style={{ maxHeight: maxCardHeight }}
							>
								<MetaphorStopCard
									key={stop.group}
									lab={lab}
									review={review}
									stop={stop}
									offscreen={geometry.openOffscreen}
								/>
							</div>
						) : (
							<MetaphorSidenote
								review={review}
								stop={stop}
								index={index}
								condensed={placement.condensed}
								dimmed={openStop !== null}
								onSelect={() => lab.selectMetaphor?.(stop.group)}
							/>
						)}
					</div>
				);
			})}
		</aside>
	);

	return paneEl ? createPortal(marginLayer, paneEl) : marginLayer;
}
