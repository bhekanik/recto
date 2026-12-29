"use client";

import {
	Check,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	Flag,
	LocateFixed,
	X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { dispatchFocusEditor } from "@/lib/keyboard/app-shortcuts";
import { cn } from "@/lib/utils";
import type { LabReview } from "@/lib/writing/lab";
import {
	currentStop,
	type MetaphorChoice,
	type MetaphorStop,
	metaphorStops,
	phrases,
	wornAlone,
} from "@/lib/writing/metaphors";
import type { LabController } from "@/lib/writing/use-lab";

export type MetaphorLab = Pick<
	LabController,
	"walkMetaphors" | "decideMetaphor" | "previousMetaphor" | "dismissReview"
> &
	Partial<
		Pick<
			LabController,
			"nextMetaphor" | "selectMetaphor" | "closeMetaphorStop" | "revealMetaphor"
		>
	>;

export const BAR_TEXT =
	"flex min-w-[min(100%,18rem)] flex-1 basis-full flex-col gap-[2px] sm:basis-0";

type MetaphorWalkProps = {
	lab: MetaphorLab;
	review: LabReview;
	inMargin?: boolean;
	offscreen?: boolean;
};

function dotColor(choice: MetaphorChoice | undefined): string {
	if (choice === "keep") return "bg-[var(--color-success)]";
	if (choice === "rework") return "bg-[var(--color-warning)]";
	return "bg-[var(--color-accent-2)]";
}

function formatPhrases(review: LabReview, stop: MetaphorStop): string {
	return phrases(review, stop)
		.map((phrase) => `“${phrase}”`)
		.join(" ");
}

function withoutDoubt(real: string | undefined): string {
	return real && /^no\b/i.test(real)
		? "it found no fault, but the picture could not happen. Look closely."
		: "it sees no problem here.";
}

export function MetaphorWalk({
	lab: controller,
	review,
	inMargin = false,
	offscreen = false,
}: MetaphorWalkProps) {
	const lab: MetaphorLab = {
		...controller,
		dismissReview: () => {
			controller.dismissReview();
			dispatchFocusEditor();
		},
	};
	const stop = currentStop(review);
	return stop ? (
		<MetaphorStopCard
			key={stop.group}
			lab={lab}
			review={review}
			stop={stop}
			offscreen={offscreen}
		/>
	) : (
		<MetaphorSummaryCard lab={lab} review={review} inMargin={inMargin} />
	);
}

export function MetaphorSummaryCard({
	lab,
	review,
	inMargin = false,
}: {
	lab: MetaphorLab;
	review: LabReview;
	inMargin?: boolean;
}) {
	const stops = metaphorStops(review);
	const worn = wornAlone(review);
	const choices = stops.map((stop) => review.walk?.decided[stop.group]);
	const kept = choices.filter((choice) => choice === "keep").length;
	const rework = choices.filter((choice) => choice === "rework").length;
	const left = stops.length - kept - rework;

	return (
		<div className="flex flex-col gap-[var(--space-2)] rounded-[var(--radius-lg)] border border-[var(--color-line)] bg-[var(--color-bg-raised)] p-[var(--space-3)] text-[length:var(--text-ui)] leading-[1.5] text-[var(--color-ink-secondary)] shadow-[var(--elevation-toolbar)]">
			<div className="flex items-start justify-between gap-[var(--space-2)]">
				<div className="flex flex-col gap-[2px]">
					<p
						className="font-medium text-[var(--color-ink-primary)]"
						role="status"
					>
						{left > 0
							? `Metaphors · ${left} to look at`
							: stops.length > 0
								? `Metaphors · all ${stops.length} looked at`
								: "Metaphors · none to stop at"}
					</p>
					{kept + rework > 0 && (
						<p className="text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)] tabular-nums">
							{kept} kept · {rework} flagged
						</p>
					)}
				</div>
				<Button
					size="icon-xs"
					variant="ghost"
					aria-label="Done"
					title="Done"
					onClick={lab.dismissReview}
				>
					<X className="size-3.5" aria-hidden />
				</Button>
			</div>
			<p className="text-[length:var(--text-ui-sm)] leading-[1.45] text-[var(--color-ink-tertiary)]">
				{rework > 0 && "Your flags are in Notes. "}
				{inMargin &&
					stops.length > 0 &&
					left > 0 &&
					"Select any note in the margin, or walk through in order. "}
				{worn > 0 &&
					`${worn} more ${worn === 1 ? "phrase has" : "phrases have"} a faint dotted line and no stop. `}
				{review.dropped > 0 &&
					`${review.dropped} could not be placed exactly and ${review.dropped === 1 ? "is" : "are"} not marked. `}
				Assist can miss some.
			</p>
			<div className="flex flex-wrap items-center gap-[var(--space-2)] pt-[var(--space-1)]">
				{stops.length > 0 && (
					<Button
						size="sm"
						variant={left > 0 ? "default" : "outline"}
						onClick={lab.walkMetaphors}
					>
						{left > 0 ? "Walk through" : "Walk through again"}
					</Button>
				)}
				<Button size="sm" variant="ghost" onClick={lab.dismissReview}>
					Done
				</Button>
			</div>
		</div>
	);
}

export function MetaphorStopCard({
	lab,
	review,
	stop,
	offscreen = false,
}: {
	lab: MetaphorLab;
	review: LabReview;
	stop: MetaphorStop;
	offscreen?: boolean;
}) {
	const [viewOpen, setViewOpen] = useState(false);
	const cardRef = useRef<HTMLDivElement>(null);
	useEffect(() => cardRef.current?.focus({ preventScroll: true }), []);

	const stops = metaphorStops(review);
	const index = stops.findIndex((other) => other.group === stop.group);
	const answers = stop.findings[0];
	const choice = review.walk?.decided[stop.group];
	const quoted = formatPhrases(review, stop);
	const hasPrevious = index > 0;
	const hasNext = index >= 0 && index < stops.length - 1;

	const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest("input, textarea, [contenteditable=true]")) return;
		if (event.key === "Escape" && lab.closeMetaphorStop) {
			event.preventDefault();
			lab.closeMetaphorStop();
			dispatchFocusEditor();
			return;
		}
		if (event.key === "ArrowLeft" && hasPrevious) {
			event.preventDefault();
			lab.previousMetaphor();
			return;
		}
		if (event.key === "ArrowRight" && hasNext && lab.nextMetaphor) {
			event.preventDefault();
			lab.nextMetaphor();
		}
	};

	return (
		<div
			ref={cardRef}
			role="dialog"
			aria-label={`Metaphor ${index + 1} of ${stops.length}`}
			tabIndex={-1}
			onKeyDown={onKeyDown}
			className="flex flex-col gap-[var(--space-3)] rounded-[var(--radius-lg)] border border-[var(--color-line-strong)] bg-[var(--color-bg-raised)] p-[var(--space-4)] text-[length:var(--text-ui)] leading-[1.55] text-[var(--color-ink-secondary)] shadow-[var(--elevation-panel)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)]"
		>
			<div className="flex items-center justify-between gap-[var(--space-2)] border-b border-[var(--color-line)] pb-[var(--space-2)]">
				<div className="flex min-w-0 items-center gap-[var(--space-2)] text-[length:var(--text-ui-sm)]">
					<span
						aria-hidden
						className={cn("size-2 shrink-0 rounded-full", dotColor(choice))}
					/>
					<span className="font-medium text-[var(--color-ink-secondary)] tabular-nums">
						{index + 1} of {stops.length}
					</span>
					{choice && (
						<span
							className={cn(
								"text-[0.75rem] font-medium",
								choice === "keep"
									? "text-[var(--color-success)]"
									: "text-[var(--color-warning)]",
							)}
						>
							· {choice === "keep" ? "kept" : "flagged"}
						</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-0.5">
					{offscreen && lab.revealMetaphor && (
						<Button
							size="xs"
							variant="ghost"
							title="Scroll to passage"
							onClick={lab.revealMetaphor}
						>
							<LocateFixed className="size-3.5" aria-hidden />
							Show
						</Button>
					)}
					<Button
						size="icon-xs"
						variant="ghost"
						aria-label="Back"
						title="Previous metaphor"
						disabled={!hasPrevious}
						onClick={lab.previousMetaphor}
					>
						<ChevronLeft className="size-4" aria-hidden />
					</Button>
					{lab.nextMetaphor && (
						<Button
							size="icon-xs"
							variant="ghost"
							aria-label="Next metaphor"
							title="Next metaphor"
							disabled={!hasNext}
							onClick={lab.nextMetaphor}
						>
							<ChevronRight className="size-4" aria-hidden />
						</Button>
					)}
					{lab.closeMetaphorStop && (
						<Button
							size="icon-xs"
							variant="ghost"
							aria-label="Return to overview"
							title="Overview (Esc)"
							onClick={lab.closeMetaphorStop}
						>
							<X className="size-3.5" aria-hidden />
						</Button>
					)}
				</div>
			</div>

			<div className="flex flex-col gap-[var(--space-2)]">
				<p className="select-text text-[0.9375rem] font-medium leading-[1.4] text-[var(--color-ink-primary)]">
					{quoted}
				</p>
				{answers?.reason && (
					<div className="flex flex-col gap-0.5 select-text">
						<span className="text-[0.75rem] font-medium tracking-[0.04em] uppercase text-[var(--color-ink-tertiary)]">
							Taken literally
						</span>
						<p className="text-[var(--color-ink-secondary)]">
							{answers.reason}
						</p>
					</div>
				)}
				{viewOpen && (
					<div
						className="flex select-text flex-col gap-[var(--space-1)] rounded-[var(--radius-md)] border border-[var(--color-line)] bg-[var(--color-bg-surface)]/75 p-[var(--space-3)] text-[length:var(--text-ui)] leading-[1.5] text-[var(--color-ink-secondary)]"
						role="status"
					>
						{answers?.feeling && (
							<p>
								<span className="text-[var(--color-ink-tertiary)]">
									Feeling:{" "}
								</span>
								{answers.feeling}
							</p>
						)}
						{answers?.real && (
							<p>
								<span className="text-[var(--color-ink-tertiary)]">
									Could it happen?{" "}
								</span>
								{answers.real}
							</p>
						)}
						<p>
							<span className="text-[var(--color-ink-tertiary)]">
								Assist’s view:{" "}
							</span>
							{answers?.doubt ?? withoutDoubt(answers?.real)}
						</p>
					</div>
				)}
			</div>

			<div className="flex flex-col gap-[var(--space-2)] border-t border-[var(--color-line)] pt-[var(--space-3)]">
				<p className="font-medium text-[var(--color-ink-primary)]">
					Does this picture do the job here?
				</p>
				<div className="grid grid-cols-2 gap-[var(--space-2)]">
					<Button
						size="sm"
						variant={choice === "keep" ? "default" : "outline"}
						onClick={() => lab.decideMetaphor("keep")}
					>
						<Check className="size-3.5" aria-hidden />
						Keep it
					</Button>
					<Button
						size="sm"
						variant={choice === "rework" ? "default" : "outline"}
						onClick={() => lab.decideMetaphor("rework")}
					>
						<Flag className="size-3.5" aria-hidden />
						Flag to rework
					</Button>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-[var(--space-2)] pt-[2px]">
					{!viewOpen ? (
						<Button
							size="sm"
							variant="ghost"
							className="-ml-2 text-[var(--color-ink-secondary)]"
							onClick={() => {
								setViewOpen(true);
								cardRef.current?.focus({ preventScroll: true });
							}}
						>
							<ChevronDown className="size-3.5" aria-hidden />
							Show Assist’s view
						</Button>
					) : (
						<span />
					)}
					<Button size="sm" variant="ghost" onClick={lab.dismissReview}>
						Done
					</Button>
				</div>
			</div>
		</div>
	);
}

export function MetaphorSidenote({
	review,
	stop,
	index,
	condensed,
	dimmed,
	onSelect,
}: {
	review: LabReview;
	stop: MetaphorStop;
	index: number;
	condensed: boolean;
	dimmed: boolean;
	onSelect: () => void;
}) {
	const answers = stop.findings[0];
	const choice = review.walk?.decided[stop.group];
	const quoted = formatPhrases(review, stop);
	const decided = choice !== undefined;

	return (
		<button
			type="button"
			onClick={onSelect}
			className={cn(
				"group block w-full rounded-[var(--radius-md)] px-2 py-1.5 text-left transition-colors duration-[var(--motion-fast)] hover:bg-[var(--color-bg-hover)]/55 focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)] focus-visible:outline-offset-2",
				dimmed
					? "opacity-45 hover:opacity-95 focus-visible:opacity-100"
					: decided
						? "opacity-60 hover:opacity-100 focus-visible:opacity-100"
						: "opacity-100",
			)}
		>
			<span className="flex items-center gap-1.5 text-[0.75rem] leading-[1.35] text-[var(--color-ink-tertiary)]">
				<span
					aria-hidden
					className={cn("size-[6px] shrink-0 rounded-full", dotColor(choice))}
				/>
				<span className="shrink-0 tabular-nums">{index + 1}</span>
				<span className="min-w-0 truncate font-medium text-[var(--color-ink-secondary)] group-hover:text-[var(--color-ink-primary)]">
					{quoted}
				</span>
				{choice && (
					<span className="shrink-0">
						· {choice === "keep" ? "kept" : "flagged"}
					</span>
				)}
			</span>
			{!condensed && answers?.reason && (
				<span className="mt-1 line-clamp-2 block text-[length:var(--text-ui)] leading-[1.45] text-[var(--color-ink-secondary)]">
					{answers.reason}
				</span>
			)}
		</button>
	);
}
