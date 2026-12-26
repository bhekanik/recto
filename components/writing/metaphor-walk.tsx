"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { dispatchFocusEditor } from "@/lib/keyboard/app-shortcuts";
import type { LabReview } from "@/lib/writing/lab";
import {
	currentStop,
	type MetaphorStop,
	metaphorStops,
	phrases,
	wornAlone,
} from "@/lib/writing/metaphors";
import type { LabController } from "@/lib/writing/use-lab";

export type MetaphorLab = Pick<
	LabController,
	"walkMetaphors" | "decideMetaphor" | "previousMetaphor" | "dismissReview"
>;

export const BAR_TEXT =
	"flex min-w-[min(100%,18rem)] flex-1 basis-full flex-col gap-[2px] sm:basis-0";

type MetaphorWalkProps = { lab: MetaphorLab; review: LabReview };

export function MetaphorWalk({ lab: controller, review }: MetaphorWalkProps) {
	const lab = {
		...controller,
		dismissReview: () => {
			controller.dismissReview();
			dispatchFocusEditor();
		},
	};
	const stop = currentStop(review);
	return stop ? (
		<Stop key={stop.group} lab={lab} review={review} stop={stop} />
	) : (
		<Summary lab={lab} review={review} />
	);
}

function Summary({ lab, review }: MetaphorWalkProps) {
	const stops = metaphorStops(review);
	const worn = wornAlone(review);
	const choices = stops.map((stop) => review.walk?.decided[stop.group]);
	const kept = choices.filter((choice) => choice === "keep").length;
	const rework = choices.filter((choice) => choice === "rework").length;
	const left = stops.length - kept - rework;
	return (
		<>
			<div className={BAR_TEXT}>
				<p className="text-[var(--color-ink-primary)]" role="status">
					{left > 0
						? `Metaphors · ${left} to look at`
						: stops.length > 0
							? `Metaphors · all ${stops.length} looked at`
							: "Metaphors · none to stop at"}
					{kept + rework > 0 && ` · ${kept} kept · ${rework} flagged`}
				</p>
				<p className="text-[var(--color-ink-tertiary)]">
					{rework > 0 && "Your flags are in Notes. "}
					{worn > 0 &&
						`${worn} more ${worn === 1 ? "phrase has" : "phrases have"} a faint dotted line and no stop. `}
					{review.dropped > 0 &&
						`${review.dropped} could not be placed exactly and ${review.dropped === 1 ? "is" : "are"} not marked. `}
					Assist can miss some.
				</p>
			</div>
			<div className="flex gap-[var(--space-2)]">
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
		</>
	);
}

function withoutDoubt(real: string | undefined): string {
	return real && /^no\b/i.test(real)
		? "it found no fault, but the picture could not happen. Look closely."
		: "it sees no problem here.";
}

function Stop({
	lab,
	review,
	stop,
}: MetaphorWalkProps & { stop: MetaphorStop }) {
	const [viewOpen, setViewOpen] = useState(false);
	const question = useRef<HTMLDivElement>(null);
	useEffect(() => question.current?.focus({ preventScroll: true }), []);

	const stops = metaphorStops(review);
	const index = stops.findIndex((other) => other.group === stop.group);
	const answers = stop.findings[0];
	const choice = review.walk?.decided[stop.group];
	return (
		<>
			<div ref={question} tabIndex={-1} className={`${BAR_TEXT} outline-none`}>
				<p className="text-[var(--color-ink-primary)]">
					{index + 1} of {stops.length} ·{" "}
					{phrases(review, stop)
						.map((phrase) => `“${phrase}”`)
						.join(" ")}
					{choice && (choice === "keep" ? " · kept" : " · flagged")}
				</p>
				{answers?.reason && (
					<p className="select-text text-[var(--color-ink-secondary)]">
						Taken literally: {answers.reason}
					</p>
				)}
				{viewOpen && (
					<div
						className="flex select-text flex-col gap-[2px] text-[var(--color-ink-secondary)]"
						role="status"
					>
						{answers?.feeling && <p>Feeling: {answers.feeling}</p>}
						{answers?.real && <p>Could it happen? {answers.real}</p>}
						<p>
							Assist’s view: {answers?.doubt ?? withoutDoubt(answers?.real)}
						</p>
					</div>
				)}
				<p className="text-[var(--color-ink-primary)]">
					Does this picture do the job here?
				</p>
			</div>
			<div className="flex flex-wrap gap-[var(--space-2)]">
				<Button
					size="sm"
					variant="outline"
					onClick={() => lab.decideMetaphor("keep")}
				>
					Keep it
				</Button>
				<Button
					size="sm"
					variant="outline"
					onClick={() => lab.decideMetaphor("rework")}
				>
					Flag to rework
				</Button>
				{!viewOpen && (
					<Button
						size="sm"
						variant="ghost"
						onClick={() => {
							setViewOpen(true);
							question.current?.focus({ preventScroll: true });
						}}
					>
						Show Assist’s view
					</Button>
				)}
				{index > 0 && (
					<Button size="sm" variant="ghost" onClick={lab.previousMetaphor}>
						Back
					</Button>
				)}
				<Button size="sm" variant="ghost" onClick={lab.dismissReview}>
					Done
				</Button>
			</div>
		</>
	);
}
