import { Button } from "@/components/ui/button";

type EmptyStateProps = {
	onCreate: () => void;
	pending?: boolean;
};

export function EmptyState({ onCreate, pending }: EmptyStateProps) {
	return (
		<div className="flex flex-1 flex-col items-center justify-center px-[var(--space-6)] py-[var(--space-8)] text-center">
			<h2
				className="text-[length:var(--text-display)] leading-[var(--leading-display)] text-[var(--color-ink-secondary)] text-balance"
				style={{ fontFamily: "var(--font-reading)" }}
			>
				A clear page.
			</h2>
			<p className="mt-[var(--space-4)] max-w-sm text-[length:var(--text-ui)] leading-[var(--leading-body)] text-[var(--color-ink-tertiary)] text-balance">
				Recto saves as you write, and keeps every version.
			</p>
			<Button
				autoFocus
				onClick={onCreate}
				disabled={pending}
				size="lg"
				className="mt-[var(--space-8)]"
			>
				{pending ? "Opening…" : "Start writing"}
			</Button>
			<p
				className="recto-key-hint mt-[var(--space-3)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]"
				aria-hidden="true"
			>
				or press <kbd className="recto-kbd">Enter</kbd>
			</p>
		</div>
	);
}
