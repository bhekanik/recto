"use client";

import { X } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type SidePanelFrameProps = {
	isTask: boolean;
	onClose: () => void;
	children: ReactNode;
};

export function SidePanelFrame({
	isTask,
	onClose,
	children,
}: SidePanelFrameProps) {
	return (
		<aside
			aria-label="Side panel"
			className={cn(
				"flex min-h-0 flex-col bg-[var(--color-bg-raised)] md:static md:h-auto md:w-[22rem] md:shrink-0 md:border-t-0 md:border-l md:border-[var(--color-line)]",
				isTask
					? "h-1/2 shrink-0 border-t border-[var(--color-line)]"
					: "absolute inset-0 z-20",
			)}
			onKeyDown={(event) => {
				if (event.nativeEvent.isComposing || event.key !== "Escape") return;
				if (event.defaultPrevented) return;
				event.preventDefault();
				event.stopPropagation();
				onClose();
			}}
		>
			{children}
		</aside>
	);
}

export function SidePanelClose({ onClose }: { onClose: () => void }) {
	return (
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label="Close side panel"
			title="Close"
			className="ml-auto text-[var(--color-ink-tertiary)]"
			onClick={onClose}
		>
			<X aria-hidden />
		</Button>
	);
}
