"use client";

import { useEffect, useState } from "react";

import { RecoveryPage } from "@/components/recovery-page";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export const SLOW_OPEN_MS = 6000;

export function OpeningPage() {
	const [isSlow, setIsSlow] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setIsSlow(true), SLOW_OPEN_MS);
		return () => clearTimeout(timer);
	}, []);

	return (
		<div role="status">
			{isSlow ? (
				<RecoveryPage
					title="Recto is slow to open"
					description="It opens as soon as it connects. If nothing changes, check your connection and reload the page. Your saved text is safe."
					documentsHref={null}
				>
					<Button size="lg" onClick={() => window.location.reload()}>
						Reload the page
					</Button>
				</RecoveryPage>
			) : (
				<div className="flex min-h-dvh items-center justify-center">
					<Skeleton className="h-8 w-32 rounded-[var(--radius-md)]" />
				</div>
			)}
		</div>
	);
}
