"use client";

import { useEffect, useSyncExternalStore } from "react";

import { RecoveryPage } from "@/components/recovery-page";
import { Button } from "@/components/ui/button";
import { DOCUMENT_LIST_PATH } from "@/lib/handoff/document-link";
import { hasDraftInThisTab } from "@/lib/sync/draft-buffer";

type ErrorPageProps = {
	error: Error & { digest?: string };
	reset: () => void;
};

const neverChanges = () => () => {};

export default function ErrorPage({ error, reset }: ErrorPageProps) {
	const hasDraft = useSyncExternalStore(
		neverChanges,
		hasDraftInThisTab,
		() => false,
	);

	useEffect(() => {
		console.error(error);
	}, [error]);

	return (
		<RecoveryPage
			title="Something went wrong"
			description={
				hasDraft
					? "Recto stopped working on this page. Your last changes are kept in this browser and come back when you open the document."
					: "Recto stopped working on this page. Text that was already saved is not affected."
			}
			documentsHref={DOCUMENT_LIST_PATH}
		>
			<Button variant="outline" size="lg" onClick={reset}>
				Try again
			</Button>
		</RecoveryPage>
	);
}
