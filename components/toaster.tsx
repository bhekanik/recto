"use client";

import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { ToastDetail } from "@/lib/ui/toast";
import { cn } from "@/lib/utils";

const TOAST_MS = 3000;
const ACTION_TOAST_MS = 8000;
const ERROR_TOAST_MS = 10_000;

/** Transient toasts, announced via a polite live region (blueprint 12 §8). */
export function Toaster() {
	const [toasts, setToasts] = useState<ToastDetail[]>([]);
	const cameFrom = useRef<EventTarget | null>(null);

	const dismiss = useCallback(
		(id: string) => setToasts((prev) => prev.filter((t) => t.id !== id)),
		[],
	);

	useEffect(() => {
		const onToast = (event: Event) => {
			const detail = (event as CustomEvent<ToastDetail>).detail;
			setToasts((prev) => [
				...prev.filter((t) => !detail.tag || t.tag !== detail.tag),
				detail,
			]);
			const shownFor = detail.action ? ACTION_TOAST_MS : TOAST_MS;
			window.setTimeout(
				() => dismiss(detail.id),
				detail.kind === "error" ? ERROR_TOAST_MS : shownFor,
			);
		};
		window.addEventListener("recto:toast", onToast);
		return () => window.removeEventListener("recto:toast", onToast);
	}, [dismiss]);

	const renderToast = (t: ToastDetail) => (
		<div
			key={t.id}
			className={cn(
				"recto-panel pointer-events-auto flex items-center gap-[var(--space-2)] rounded-[var(--radius-md)] px-[var(--space-4)] py-[var(--space-2)] text-[length:var(--text-ui-sm)]",
				t.kind === "error"
					? "text-[var(--color-danger)]"
					: t.kind === "success"
						? "text-[var(--color-ink-primary)]"
						: "text-[var(--color-ink-secondary)]",
			)}
		>
			{t.kind === "success" && (
				<span
					aria-hidden
					className="size-1.5 rounded-full bg-[var(--color-success)]"
				/>
			)}
			{t.message}
			{t.action && (
				<Button
					variant="ghost"
					size="xs"
					className="-mr-2 text-[var(--color-ink-primary)] underline underline-offset-2"
					onFocus={(event) => {
						cameFrom.current = event.relatedTarget;
					}}
					onClick={() => {
						t.action?.run();
						dismiss(t.id);
						if (cameFrom.current instanceof HTMLElement)
							cameFrom.current.focus({ preventScroll: true });
					}}
				>
					{t.action.label}
				</Button>
			)}
			{t.kind === "error" && (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label="Dismiss"
					onClick={() => dismiss(t.id)}
				>
					<X aria-hidden />
				</Button>
			)}
		</div>
	);

	const errors = toasts.filter((t) => t.kind === "error");
	const others = toasts.filter((t) => t.kind !== "error");

	return (
		<div className="pointer-events-none fixed inset-x-0 bottom-10 z-[120] flex flex-col items-center gap-[var(--space-2)]">
			{/* Errors are announced assertively; everything else politely (§8). */}
			<div role="alert" aria-live="assertive" className="contents">
				{errors.map(renderToast)}
			</div>
			<div role="status" aria-live="polite" className="contents">
				{others.map(renderToast)}
			</div>
		</div>
	);
}
