"use client";

import { useEffect, useState } from "react";

import { LazyDialog } from "@/components/lazy-dialog";
import { studioDialogs } from "@/lib/studio/load";
import { connectAskHost, type PendingQuestion } from "@/lib/ui/ask";

export function AskHost() {
	const [pending, setPending] = useState<PendingQuestion | null>(null);
	useEffect(() => connectAskHost(setPending), []);
	return (
		<LazyDialog
			module={studioDialogs}
			open={pending !== null}
			onClose={() => pending?.answer(null)}
		>
			{({ AskDialog }) => pending && <AskDialog {...pending} />}
		</LazyDialog>
	);
}
