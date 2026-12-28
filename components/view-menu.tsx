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
	if (display.compactStatusBar) return null;
	const pct = Math.round(display.readingScale * 100);
	const atMin = display.readingScale <= READING_SCALE_MIN;
	const atMax = display.readingScale >= READING_SCALE_MAX;
	return (
		<div
			role="toolbar"
			aria-label="Display controls"
			className="hidden lg:flex items-center"
		>
			<Button
				variant="ghost"
				size="sm"
				aria-label={
					display.readingFont === "serif"
						? "Serif, switch to sans-serif"
						: "Sans, switch to serif"
				}
				title={
					display.readingFont === "serif"
						? "Switch to sans-serif"
						: "Switch to serif"
				}
				onClick={display.toggleReadingFont}
			>
				{display.readingFont === "serif" ? "Serif" : "Sans"}
			</Button>
			<Button
				variant="ghost"
				size="icon-sm"
				disabled={atMin}
				aria-label="Decrease text size"
				title={atMin ? "Minimum text size" : "Decrease text size"}
				onClick={display.zoomOut}
			>
				<Minus aria-hidden />
			</Button>
			<Button
				variant="ghost"
				size="sm"
				aria-label={`${pct}%, reset text size`}
				title="Reset text size"
				onClick={display.zoomReset}
			>
				{pct}%
			</Button>
			<Button
				variant="ghost"
				size="icon-sm"
				disabled={atMax}
				aria-label="Increase text size"
				title={atMax ? "Maximum text size" : "Increase text size"}
				onClick={display.zoomIn}
			>
				<Plus aria-hidden />
			</Button>
			<Button
				variant="ghost"
				size="sm"
				aria-pressed={display.showsSheet}
				title={display.showsSheet ? "Hide page sheet" : "Show page sheet"}
				className="aria-pressed:bg-[var(--color-accent-wash)] aria-pressed:text-[var(--color-ink-primary)]"
				onClick={display.toggleSheet}
			>
				Page sheet
			</Button>
		</div>
	);
}
