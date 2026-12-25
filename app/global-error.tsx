"use client";

import ErrorPage from "@/app/error";
import { useAppliedAppearance } from "@/lib/studio/use-resolved-appearance";

import "./globals.css";

type GlobalErrorProps = {
	error: Error & { digest?: string };
	reset: () => void;
};

export default function GlobalError(props: GlobalErrorProps) {
	const appearance = useAppliedAppearance();

	return (
		<html lang="en" className={appearance === "dark" ? "dark" : undefined}>
			<body className="min-h-dvh antialiased">
				<ErrorPage {...props} />
			</body>
		</html>
	);
}
