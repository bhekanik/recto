"use client";

import { Minus, Plus } from "lucide-react";
import { useState } from "react";
import { LazyPopover } from "@/components/lazy-popover";
import { Button } from "@/components/ui/button";
import type { ViewMenuState } from "@/components/view-menu-content";
import {
	READING_SCALE_MAX,
	READING_SCALE_MIN,
} from "@/lib/studio/settings-schema";

export function ViewMenu({
	label = "View options",
	...state
}: ViewMenuState & { label?: string }) {
	const [open, setOpen] = useState(false);
	return (
		<LazyPopover
			open={open}
			onOpenChange={setOpen}
			trigger={
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={label}
					title={label}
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

export function StatusDisplay(state: ViewMenuState) {
	const display = state.settings;
	return (
		<>
			<div
				className={
					display.compactStatusBar
						? "hidden sm:block"
						: "hidden sm:block lg:hidden"
				}
			>
				<ViewMenu {...state} label="Display settings" />
			</div>
			{!display.compactStatusBar && (
				<div
					role="toolbar"
					aria-label="Display controls"
					className="hidden lg:flex items-center"
				>
					<Button variant="ghost" size="sm" onClick={display.toggleReadingFont}>
						{display.readingFont === "serif" ? "Serif" : "Sans"}
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						disabled={display.readingScale <= READING_SCALE_MIN}
						aria-label="Zoom out"
						onClick={display.zoomOut}
					>
						<Minus aria-hidden />
					</Button>
					<Button
						variant="ghost"
						size="sm"
						aria-label="Reset zoom"
						onClick={display.zoomReset}
					>
						{Math.round(display.readingScale * 100)}%
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						disabled={display.readingScale >= READING_SCALE_MAX}
						aria-label="Zoom in"
						onClick={display.zoomIn}
					>
						<Plus aria-hidden />
					</Button>
					<Button
						variant="ghost"
						size="sm"
						aria-pressed={display.showsSheet}
						onClick={display.toggleSheet}
					>
						Page sheet
					</Button>
				</div>
			)}
		</>
	);
}
