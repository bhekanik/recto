"use client";

import { Share } from "lucide-react";
import { useState } from "react";

import { LazyPopover } from "@/components/lazy-popover";
import type { ShareMenuActions } from "@/components/share-menu-content";
import { Button } from "@/components/ui/button";

export function ShareMenu(actions: ShareMenuActions) {
	const [open, setOpen] = useState(false);
	return (
		<LazyPopover
			open={open}
			onOpenChange={setOpen}
			trigger={
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Share and export"
					title="Share and export"
					className="text-[var(--color-ink-tertiary)]"
				>
					<Share aria-hidden />
				</Button>
			}
		>
			{({ ShareMenuContent }) => (
				<ShareMenuContent {...actions} onClose={() => setOpen(false)} />
			)}
		</LazyPopover>
	);
}
