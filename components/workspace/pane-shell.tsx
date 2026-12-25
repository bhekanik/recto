"use client";

import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { type Mode, modeToLabel, type VimSubMode } from "@/lib/modes/types";
import { cn } from "@/lib/utils";

type PaneShellProps = {
	paneId: string;
	title: string;
	mode: Mode;
	vimSubMode?: VimSubMode;
	isActive: boolean;
	onFocus: () => void;
	canClose: boolean;
	onClose: () => void;
	notice?: React.ReactNode;
	children: React.ReactNode;
};

/**
 * Borderless, full-bleed writing surface (Bear-like). A pane on its own shows no
 * chrome at all — the canvas owns the screen. With more than one pane open, each
 * gets the same slim header (title, writing view, close), so moving between them
 * never shifts the text; the active one is told apart by its ink.
 */
export function PaneShell({
	paneId,
	title,
	mode,
	vimSubMode,
	isActive,
	onFocus,
	canClose,
	onClose,
	notice,
	children,
}: PaneShellProps) {
	return (
		<div
			data-pane-id={paneId}
			data-active={isActive || undefined}
			className="relative flex h-full min-h-0 flex-col overflow-hidden bg-[var(--color-bg-surface)]"
			onPointerDown={onFocus}
		>
			{canClose && (
				<header
					className={cn(
						"flex shrink-0 items-center justify-between gap-[var(--space-2)] border-b border-[var(--color-line)] bg-[var(--color-bg-app)]/40 px-[var(--space-3)] py-1.5 text-[length:var(--text-ui-sm)]",
						isActive
							? "text-[var(--color-ink-primary)]"
							: "text-[var(--color-ink-tertiary)]",
					)}
				>
					<span className="min-w-0 truncate">{title}</span>
					<div className="flex shrink-0 items-center gap-[var(--space-2)]">
						<span className="text-[var(--color-ink-tertiary)]">
							{modeToLabel(mode, vimSubMode)}
						</span>
						<Button
							variant="ghost"
							size="icon-xs"
							title="Close this side (Ctrl+Shift+W)"
							aria-label={`Close ${title}`}
							// Don't let the press bubble to the pane's focus handler.
							onPointerDown={(event) => event.stopPropagation()}
							onClick={(event) => {
								event.stopPropagation();
								onClose();
							}}
						>
							<X aria-hidden />
						</Button>
					</div>
				</header>
			)}
			{notice}
			<div className="min-h-0 flex-1 overflow-hidden">{children}</div>
		</div>
	);
}
