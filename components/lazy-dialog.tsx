"use client";

import { type ReactNode, useEffect, useState } from "react";

import { type LazyModule, useLazyModule } from "@/lib/loading/lazy-module";
import { useHeldKeys } from "@/lib/loading/use-held-keys";
import { toast } from "@/lib/ui/toast";
import { cn } from "@/lib/utils";

const NOTICE_DELAY_MS = 400;

type LazyDialogProps<T> = {
	module: LazyModule<T>;
	open: boolean;
	onClose: () => void;
	children: (loaded: T) => ReactNode;
};

export function LazyDialog<T>({
	module,
	open,
	onClose,
	children,
}: LazyDialogProps<T>) {
	const loaded = useLazyModule(module);
	if (loaded) return children(loaded);
	return open ? <PendingDialog load={module.load} onClose={onClose} /> : null;
}

export function PendingDialog({
	load,
	onClose,
}: {
	load: () => Promise<unknown>;
	onClose: () => void;
}) {
	const [isSlow, setIsSlow] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setIsSlow(true), NOTICE_DELAY_MS);
		return () => clearTimeout(timer);
	}, []);
	useHeldKeys(load, (reason) => {
		if (reason === "failed") {
			toast(
				"That did not open. Check your connection, then try again.",
				"error",
			);
		}
		onClose();
	});
	return (
		<div
			role="status"
			className={cn(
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
