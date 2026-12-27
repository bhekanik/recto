"use client";

import type { ReactNode } from "react";

import type { GoalPopoverContentProps } from "@/components/goal-popover-content";
import { LazyPopover } from "@/components/lazy-popover";
import { cn } from "@/lib/utils";

type GoalPopoverProps = GoalPopoverContentProps & {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The trigger contents (the status-bar goal widget / set-goal affordance). */
	children: ReactNode;
	/** Accessible name + tooltip for the trigger button. */
	triggerLabel: string;
	/** Class string for the trigger button. */
	triggerClassName?: string;
};

/**
 * Quiet popover for configuring word goals — per-device targets plus the two A/B
 * toggles (ring vs bar, document vs daily scope). Display-only; never blocks
 * typing. Styled with existing OKLCH tokens only. (plan 002)
 */
export function GoalPopover({
	open,
	onOpenChange,
	children,
	triggerLabel,
	triggerClassName,
	...content
}: GoalPopoverProps) {
	return (
		<LazyPopover
			open={open}
			onOpenChange={onOpenChange}
			trigger={
				<button
					type="button"
					className={cn("flex items-center", triggerClassName)}
					title={triggerLabel}
					aria-label={triggerLabel}
				>
					{children}
				</button>
			}
		>
			{({ GoalPopoverContent }) => <GoalPopoverContent {...content} />}
		</LazyPopover>
	);
}
