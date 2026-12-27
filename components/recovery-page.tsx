import type { ReactNode } from "react";

import { buttonVariants } from "@/components/ui/button";

type RecoveryPageProps = {
	title: string;
	description: string;
	documentsHref?: string | null;
	children?: ReactNode;
};

export function RecoveryPage({
	title,
	description,
	documentsHref = "/",
	children,
}: RecoveryPageProps) {
	return (
		<main className="flex min-h-dvh flex-col items-center justify-center bg-[var(--color-bg-app)] px-[var(--space-6)] py-[var(--space-8)] text-center">
			<p className="font-[family-name:var(--font-app-serif)] text-[length:var(--text-ui)] font-semibold text-[var(--color-ink-secondary)]">
				Recto
			</p>
			<h1 className="mt-[var(--space-5)] text-[length:var(--text-display)] leading-[var(--leading-display)] text-balance text-[var(--color-ink-primary)]">
				{title}
			</h1>
			<p className="mt-[var(--space-3)] max-w-sm text-[length:var(--text-ui)] leading-[var(--leading-body)] text-pretty text-[var(--color-ink-secondary)]">
				{description}
			</p>
			<div className="mt-[var(--space-6)] flex flex-wrap items-center justify-center gap-[var(--space-2)]">
				{documentsHref !== null && (
					<a href={documentsHref} className={buttonVariants({ size: "lg" })}>
						Open your documents
					</a>
				)}
				{children}
			</div>
		</main>
	);
}
