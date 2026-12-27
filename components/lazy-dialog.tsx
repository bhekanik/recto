"use client";

import { type ReactNode, type RefObject, useEffect, useState } from "react";

import { type LazyModule, useLazyModule } from "@/lib/loading/lazy-module";
import { usePendingSurface } from "@/lib/loading/use-pending-surface";
import { toast } from "@/lib/ui/toast";
import { cn } from "@/lib/utils";

const NOTICE_DELAY_MS = 400;

type LazyDialogProps<T> = {
	module: LazyModule<T>;
	open: boolean;
	onClose: () => void;
	onFailed?: () => void;
	children: (loaded: T) => ReactNode;
};

export function LazyDialog<T>({
	module,
	open,
	onClose,
	onFailed,
	children,
}: LazyDialogProps<T>) {
	const loaded = useLazyModule(module);
	if (loaded) return children(loaded);
	if (!open) return null;
	return (
		<PendingDialog load={module.load} onClose={onClose} onFailed={onFailed} />
	);
}

export function PendingDialog({
	load,
	onClose,
	onFailed = onClose,
	menuTrigger,
}: {
	load: () => Promise<unknown>;
	onClose: () => void;
	onFailed?: () => void;
	menuTrigger?: RefObject<HTMLElement | null>;
}) {
	const [isSlow, setIsSlow] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setIsSlow(true), NOTICE_DELAY_MS);
		return () => clearTimeout(timer);
	}, []);
	const ref = usePendingSurface({
		load,
		menuTrigger,
		onEnd: (reason) => {
			if (reason !== "failed") {
				onClose();
				return;
			}
			toast(
				"That did not open. Check your connection, then try again.",
				"error",
			);
			onFailed();
		},
	});
	return (
		<div
			ref={ref}
			role="status"
			tabIndex={-1}
			className={cn(
				"outline-none",
				isSlow && "recto-scrim fixed inset-0 z-[120] grid place-items-center",
			)}
		>
			{isSlow && (
				<p className="recto-panel px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]">
					Opening…
				</p>
			)}
		</div>
	);
}
