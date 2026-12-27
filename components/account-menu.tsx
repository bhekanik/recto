"use client";

import { CircleUserRound } from "lucide-react";
import { useState } from "react";

import type { AccountMenuActions } from "@/components/account-menu-content";
import { LazyPopover } from "@/components/lazy-popover";
import { Button } from "@/components/ui/button";

export function AccountMenu(actions: AccountMenuActions) {
	const [open, setOpen] = useState(false);
	return (
		<LazyPopover
			open={open}
			onOpenChange={setOpen}
			trigger={
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Account"
					title="Account"
					className="text-[var(--color-ink-tertiary)]"
				>
					<CircleUserRound aria-hidden />
				</Button>
			}
		>
			{({ AccountMenuContent }) => (
				<AccountMenuContent {...actions} onClose={() => setOpen(false)} />
			)}
		</LazyPopover>
	);
}
