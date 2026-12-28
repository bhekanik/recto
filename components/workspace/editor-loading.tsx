"use client";

import { type ReactNode, useCallback, useEffect, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export function EditorSkeleton() {
	return (
		<Skeleton className="m-[var(--space-4)] min-h-[30vh] rounded-[var(--radius-lg)]" />
	);
}

export function LoadFailed({
	title,
	onRetry,
}: {
	title: string;
	onRetry: () => void;
}) {
	return (
		<div className="p-[var(--space-4)]">
			<Alert>
				<AlertTitle>{title}</AlertTitle>
				<AlertDescription>
					Your text is safe. Check your connection, then try again. If that
					doesn't work, reload the page.
				</AlertDescription>
				<Button className="mt-2 justify-self-start" size="sm" onClick={onRetry}>
					Try again
				</Button>
			</Alert>
		</div>
	);
}

export function EditorLoading({
	load,
	onRetry,
	fallback,
}: {
	load: () => Promise<unknown>;
	onRetry?: () => void;
	fallback?: ReactNode;
}) {
	const [hasFailed, setHasFailed] = useState(false);
	const start = useCallback(() => {
		setHasFailed(false);
		load().catch(() => setHasFailed(true));
	}, [load]);
	useEffect(start, [start]);

	if (!hasFailed) return fallback ?? <EditorSkeleton />;
	const retry = () => {
		start();
		onRetry?.();
	};
	return <LoadFailed title="This view did not load" onRetry={retry} />;
}

const NOTICE_DELAY_MS = 400;

/** Floats over text that can be read but not changed yet (ADR-44). */
export function OpeningNotice({
	isActive,
	onRetry,
}: {
	isActive: boolean;
	onRetry: (() => void) | null;
}) {
	const [isShown, setIsShown] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setIsShown(true), NOTICE_DELAY_MS);
		return () => clearTimeout(timer);
	}, []);
	useEffect(() => {
		if (!isActive) return;
		const showOnKey = ({ key, target, ctrlKey, metaKey }: KeyboardEvent) => {
			const isElsewhere =
				target instanceof Element && target.closest("input, textarea");
			if (key.length === 1 && !ctrlKey && !metaKey && !isElsewhere)
				setIsShown(true);
		};
		window.addEventListener("keydown", showOnKey, true);
		return () => window.removeEventListener("keydown", showOnKey, true);
	}, [isActive]);

	return (
		<div
			role="status"
			className="pointer-events-none absolute inset-x-0 bottom-[var(--space-4)] z-20 flex justify-center px-[var(--space-4)]"
		>
			{(isShown || onRetry) && (
				<Alert role="none" className="pointer-events-auto w-auto max-w-prose">
					<AlertDescription>
						{onRetry
							? "This document did not open fully, so you can't type yet. Your text is safe. Check your connection, then try again."
							: "Opening. You can read now, and type in a moment."}
					</AlertDescription>
					{onRetry && (
						<Button
							className="mt-2 justify-self-start"
							size="sm"
							onClick={onRetry}
						>
							Try again
						</Button>
					)}
				</Alert>
			)}
		</div>
	);
}
