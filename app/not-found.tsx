import type { Metadata } from "next";

import { RecoveryPage } from "@/components/recovery-page";

export const metadata: Metadata = { title: "Page not found · Recto" };

export default function NotFound() {
	return (
		<RecoveryPage
			title="This page doesn’t exist"
			description="The link may be old or incomplete. Your documents are not affected."
		/>
	);
}
