import type { ReactNode } from "react";

import { Providers } from "@/components/providers";

export default function CloudLayout({
	children,
}: Readonly<{
	children: ReactNode;
}>) {
	return <Providers>{children}</Providers>;
}
