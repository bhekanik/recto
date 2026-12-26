"use client";

import { useCallback, useEffect, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export function EditorSkeleton() {
	return (
		<Skeleton className="m-[var(--space-4)] min-h-[30vh] rounded-[var(--radius-lg)]" />
	);
}

export function EditorLoading({ load }: { load: () => Promise<unknown> }) {
	const [hasFailed, setHasFailed] = useState(false);
	const start = useCallback(() => {
		setHasFailed(false);
		load().catch(() => setHasFailed(true));
	}, [load]);
	useEffect(start, [start]);

	if (!hasFailed) return <EditorSkeleton />;
	return (
		<div className="p-[var(--space-4)]">
			<Alert>
				<AlertTitle>This view did not load</AlertTitle>
				<AlertDescription>
					Your text is safe. Check your connection, then try again. If that
					doesn't work, reload the page.
				</AlertDescription>
				<Button className="mt-2 justify-self-start" size="sm" onClick={start}>
					Try again
				</Button>
			</Alert>
		</div>
	);
}
