"use client";

import type { ReactNode } from "react";

import { QueryFailed } from "@/components/query-failed";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ASSIST_FOCUS_ID } from "@/lib/ai/assist";
import type { ActionId } from "@/lib/keyboard/actions";
import { REVIEW_PASSES, TRIM_PRESETS } from "@/lib/writing/lab";

export type AssistView = "menu" | "review" | "related";
export type AssistAvailability =
	| "ready"
	| "off"
	| "shared"
	| "not-owned"
	| "unknown";

type AssistPanelProps = {
	availability: AssistAvailability;
	/** Set when the check that decides `availability` failed. */
	onCheckAgain: (() => void) | null;
	busy: boolean;
	reviewFirst: boolean;
	result: ReactNode | null;
	savedKeyLast4: string | null | undefined;
	onBack: () => void;
	onReviewFirstChange: () => void;
	onRun: (id: ActionId) => void;
	onManageKey: () => void;
	onManageShare?: () => void;
};

const UNAVAILABLE = {
	shared:
		"Assist is off while this document is shared, so reviewers only see your words. Stop sharing to use it again.",
	"not-owned": "Assist only works on documents you own.",
} as const;

function Group({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-[var(--space-1)]">
			<h2 className="font-medium text-[var(--color-ink-tertiary)]">{title}</h2>
			{children}
		</section>
	);
}

export function AssistPanel({
	availability,
	onCheckAgain,
	busy,
	reviewFirst,
	result,
	savedKeyLast4,
	onBack,
	onReviewFirstChange,
	onRun,
	onManageKey,
	onManageShare,
}: AssistPanelProps) {
	const body = "flex flex-col gap-[var(--space-5)] p-[var(--space-4)]";
	if (availability === "unknown") {
		return (
			<div className={body}>
				{onCheckAgain ? (
					<QueryFailed onRetry={onCheckAgain}>
						Recto could not check if Assist can be used here. It stays off until
						the check works.
					</QueryFailed>
				) : (
					<p className="text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]">
						Loading…
					</p>
				)}
			</div>
		);
	}
	if (availability === "shared" || availability === "not-owned") {
		return (
			<div className={body}>
				<p className="text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]">
					{UNAVAILABLE[availability]}
				</p>
				{availability === "shared" && onManageShare && (
					<Button
						size="sm"
						variant="outline"
						className="self-start"
						onClick={onManageShare}
					>
						Manage sharing
					</Button>
				)}
			</div>
		);
	}
	if (availability === "off") {
		return (
			<div className={body}>
				<p className="text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]">
					Assist can review your draft, suggest cuts and other wordings, and
					find related passages in your other documents. You decide what to
					keep.
				</p>
				<Button
					size="sm"
					className="self-start"
					onClick={() => onRun("toggle-ai")}
				>
					Turn on Assist
				</Button>
			</div>
		);
	}
	if (result) {
		return (
			<div className={body}>
				<Button
					id={ASSIST_FOCUS_ID}
					variant="ghost"
					size="sm"
					className="-ml-2 self-start"
					onClick={onBack}
				>
					Back to Assist
				</Button>
				{result}
			</div>
		);
	}
	const item = (id: ActionId, label: string) => (
		<Button
			key={id}
			variant="ghost"
			size="sm"
			disabled={busy}
			className="-mx-2 justify-start px-2 font-normal"
			onClick={() => onRun(id)}
		>
			{label}
		</Button>
	);
	return (
		<div className={`${body} text-[length:var(--text-ui-sm)]`}>
			<Group title="Review">
				{REVIEW_PASSES.map(({ pass, label }) => item(`lab-${pass}`, label))}
				{item("ai-critique", "Review the whole draft")}
			</Group>
			<Group title="Shorten">
				<div className="flex gap-[var(--space-1)]">
					{TRIM_PRESETS.map(({ target, label }) => (
						<Button
							key={target}
							variant="outline"
							size="sm"
							disabled={busy}
							aria-label={`${target}%, ${label.toLowerCase()}`}
							title={label}
							className="flex-1 font-normal"
							onClick={() => onRun(`lab-trim-${target}`)}
						>
							{target}%
						</Button>
					))}
				</div>
			</Group>
			<Group title="Selected text">
				{item("ai-transform", "Rewrite…")}
				{item("ai-alternatives", "Suggest wordings")}
			</Group>
			<Group title="Your other documents">
				{item("ai-related", "Find related passages")}
			</Group>
			<div className="flex items-center gap-[var(--space-3)] border-t border-[var(--color-line)] pt-[var(--space-3)]">
				<span id="assist-review-first" className="flex-1">
					Ask before a rewrite is kept
				</span>
				<Switch
					aria-labelledby="assist-review-first"
					checked={reviewFirst}
					onCheckedChange={onReviewFirstChange}
				/>
			</div>
			<div className="flex flex-col gap-[var(--space-1)]">
				<Button
					id={ASSIST_FOCUS_ID}
					variant="ghost"
					size="sm"
					className="-ml-2 self-start text-[var(--color-ink-tertiary)]"
					onClick={onManageKey}
				>
					{savedKeyLast4
						? `OpenRouter key ending ${savedKeyLast4}`
						: savedKeyLast4 === null
							? "Add your OpenRouter key"
							: "Your OpenRouter key"}
				</Button>
				<Button
					variant="ghost"
					size="sm"
					className="-ml-2 self-start text-[var(--color-ink-tertiary)]"
					onClick={() => onRun("toggle-ai")}
				>
					Turn off Assist
				</Button>
			</div>
		</div>
	);
}
