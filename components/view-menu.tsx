"use client";

import { useState } from "react";

import { LazyPopover } from "@/components/lazy-popover";
import { Button } from "@/components/ui/button";
import type { ViewMenuState } from "@/components/view-menu-content";

export function ViewMenu(state: ViewMenuState) {
	const [open, setOpen] = useState(false);
	return (
		<LazyPopover
			open={open}
			onOpenChange={setOpen}
			trigger={
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="View options"
					title="View options"
					className="text-[var(--color-ink-tertiary)]"
				>
					<span
						aria-hidden
						className="font-[family-name:var(--font-app-serif)] text-[length:var(--text-ui)]"
					>
						Aa
					</span>
				</Button>
			}
		>
			{({ ViewMenuContent }) => (
				<ViewMenuContent {...state} onClose={() => setOpen(false)} />
			)}
		</LazyPopover>
	);
}
