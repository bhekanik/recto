"use client";

import { Button } from "@/components/ui/button";
import { type LabReview, reviewLabel } from "@/lib/writing/lab";
import type { LabController } from "@/lib/writing/use-lab";

type FindingsPanelProps = {
	review: LabReview;
	lab: Pick<
		LabController,
		"dismissFinding" | "showFinding" | "compareFinding" | "compareOpenings"
	>;
};

/**
 * One review of the draft: the assessment, then each finding with its reason.
 * A suggestion is never applied from here; `Compare wording` adds it as an
 * alternative so the writer reads it in place first.
 */
export function FindingsPanel({ review, lab }: FindingsPanelProps) {
	const openings = review.openings.length;
	return (
		<div className="flex flex-col gap-[var(--space-4)] text-[length:var(--text-ui-sm)]">
			<h2 className="font-medium text-[var(--color-ink-primary)]">
				{reviewLabel(review.pass)}
			</h2>
			{review.assessment && (
				<p className="select-text text-[var(--color-ink-primary)]">
					{review.assessment}
				</p>
			)}
			{review.opening && openings > 0 && (
				<Button
					size="sm"
					variant="outline"
					className="self-start"
					onClick={() => void lab.compareOpenings()}
				>
					Compare {openings} opening{openings === 1 ? "" : "s"}
				</Button>
			)}
			{review.findings.length > 0 ? (
				<ul className="flex flex-col gap-[var(--space-4)]">
					{review.findings.map((finding, index) => (
						<li
							key={`${finding.from}:${finding.to}:${finding.reason}`}
							className="flex flex-col gap-[var(--space-1)]"
						>
							<q className="line-clamp-3 italic text-[var(--color-ink-secondary)]">
								{review.text.slice(finding.from, finding.to)}
							</q>
							<p className="select-text text-[var(--color-ink-primary)]">
								{finding.reason}
							</p>
							<div className="flex flex-wrap gap-[var(--space-1)]">
								<Button
									size="xs"
									variant="ghost"
									onClick={() => lab.showFinding(index)}
								>
									Show
								</Button>
								{finding.suggestion !== undefined && (
									<Button
										size="xs"
										variant="ghost"
										onClick={() => void lab.compareFinding(index)}
									>
										Compare wording
									</Button>
								)}
								<Button
									size="xs"
									variant="ghost"
									onClick={() => lab.dismissFinding(index)}
								>
									Dismiss
								</Button>
							</div>
						</li>
					))}
				</ul>
			) : (
				<p className="text-[var(--color-ink-tertiary)]">
					No passages to point at.
				</p>
			)}
			{review.dropped > 0 && (
				<p className="text-[var(--color-ink-tertiary)]">
					{review.dropped} point{review.dropped === 1 ? "" : "s"} could not be
					matched to exact words in the draft and{" "}
					{review.dropped === 1 ? "was" : "were"} left out.
				</p>
			)}
		</div>
	);
}
