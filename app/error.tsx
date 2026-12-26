"use client";

import { useEffect } from "react";

import { RecoveryPage } from "@/components/recovery-page";
import { Button } from "@/components/ui/button";

type ErrorPageProps = {
	error: Error & { digest?: string };
	reset: () => void;
};

export default function ErrorPage({ error, reset }: ErrorPageProps) {
	useEffect(() => {
		console.error(error);
	}, [error]);

	return (
		<RecoveryPage
			title="Recto couldn’t open this"
			description="The link may be incomplete, or you may no longer have access. If you were writing, try again first."
		>
			<Button variant="outline" size="lg" onClick={reset}>
				Try again
			</Button>
		</RecoveryPage>
	);
}
