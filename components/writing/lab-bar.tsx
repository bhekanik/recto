"use client";

import { LoaderCircle } from "lucide-react";
import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import { dispatchFocusEditor } from "@/lib/keyboard/app-shortcuts";
import {
	type LabProposal,
	proposalWords,
	reviewLabel,
	trimLabel,
} from "@/lib/writing/lab";
import type { LabController } from "@/lib/writing/use-lab";
import { BAR_TEXT, type MetaphorLab, MetaphorWalk } from "./metaphor-walk";

function thenWrite(done: () => void): void {
	done();
	dispatchFocusEditor();
}

type LabBarProps = {
	lab: Pick<
		LabController,
		| "busy"
		| "proposal"
		| "review"
		| "makeCuts"
		| "walk"
		| "decide"
		| "dismissProposal"
	> &
		MetaphorLab;
};

/**
 * Under the draft while the Lab reads it or shows a proposal: how much the
 * cuts would take, and the choices (make the cuts, walk through them, or set
 * the proposal aside). The Mac's `LabBar`, with its wording.
 */
export function LabBar({ lab }: LabBarProps) {
	const { busy, proposal } = lab;
	const reading =
		busy?.kind === "trim"
			? trimLabel(busy.target)
			: busy?.kind === "review"
				? reviewLabel(busy.pass)
				: null;
	const metaphors = lab.review?.walk ? lab.review : null;
	if (!reading && !proposal && !metaphors) return null;
	return (
		<section
			aria-label={
				metaphors && !reading && !proposal ? "Metaphors" : "Suggested cuts"
			}
			className="flex shrink-0 flex-wrap items-center gap-x-[var(--space-3)] gap-y-[var(--space-2)] border-t border-[var(--color-line)] bg-[var(--color-bg-raised)] px-[var(--space-4)] py-[var(--space-2)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]"
		>
			{reading ? (
				<p className="flex items-center gap-[var(--space-2)]" role="status">
					<LoaderCircle
						aria-hidden
						className="size-3.5 animate-spin motion-reduce:animate-none"
					/>
					{reading} · Reading the draft…
				</p>
			) : proposal && proposal.walking !== null ? (
				<Walkthrough lab={lab} proposal={proposal} index={proposal.walking} />
			) : proposal ? (
				<Summary lab={lab} proposal={proposal} />
			) : metaphors ? (
				<MetaphorWalk lab={lab} review={metaphors} />
			) : null}
		</section>
	);
}

function Summary({
	lab,
	proposal,
}: {
	lab: LabBarProps["lab"];
	proposal: LabProposal;
}) {
	const { before, after, percent } = useMemo(
		() => proposalWords(proposal),
		[proposal],
	);
	const allKept = proposal.kept.length === proposal.cuts.length;
	return (
		<>
			<div className={BAR_TEXT}>
				<p className="text-[var(--color-ink-primary)]">
					{trimLabel(proposal.target)} · {before} → {after} words · −{percent}%
				</p>
				<p className="text-[var(--color-ink-tertiary)]">
					Crossed-out words would go. Select one to keep it.
					{proposal.dropped > 0 &&
						` ${proposal.dropped} ${proposal.dropped === 1 ? "suggestion" : "suggestions"} could not be placed exactly and ${proposal.dropped === 1 ? "was" : "were"} left out.`}
				</p>
			</div>
			<div className="flex gap-[var(--space-2)]">
				<Button
					size="sm"
					disabled={allKept}
					onClick={() => void lab.makeCuts()}
				>
					Make the cuts
				</Button>
				<Button size="sm" variant="outline" onClick={lab.walk}>
					Walk through
				</Button>
				<Button
					size="sm"
					variant="ghost"
					onClick={() => thenWrite(lab.dismissProposal)}
				>
					Done
				</Button>
			</div>
		</>
	);
}

function Walkthrough({
	lab,
	proposal,
	index,
}: {
	lab: LabBarProps["lab"];
	proposal: LabProposal;
	index: number;
}) {
	const cut = proposal.cuts[index];
	const kept = proposal.kept.includes(index);
	return (
		<>
			<div className={BAR_TEXT}>
				<p className="text-[var(--color-ink-primary)]">
					Cut {index + 1} of {proposal.cuts.length}
					{kept && " · kept"}
				</p>
				<p className="text-[var(--color-ink-tertiary)]">
					{cut?.reason ? cut.reason : "No reason given."}
				</p>
			</div>
			<div className="flex gap-[var(--space-2)]">
				<Button size="sm" variant="outline" onClick={() => lab.decide(true)}>
					Keep the words
				</Button>
				<Button size="sm" variant="outline" onClick={() => lab.decide(false)}>
					Cut them
				</Button>
				<Button
					size="sm"
					variant="ghost"
					onClick={() => thenWrite(lab.dismissProposal)}
				>
					Done
				</Button>
			</div>
		</>
	);
}
