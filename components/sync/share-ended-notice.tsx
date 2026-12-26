import { cn } from "@/lib/utils";

export function ShareEndedNotice({ hasEnded }: { hasEnded: boolean }) {
	return (
		<p
			role="status"
			className={cn(
				hasEnded &&
					"shrink-0 border-b border-[var(--color-line)] bg-[var(--color-bg-app)] px-[var(--space-4)] py-[var(--space-2)] text-pretty text-[length:var(--text-ui-sm)] text-[var(--color-ink-primary)]",
			)}
		>
			{hasEnded &&
				"This draft is no longer shared with you. Changes you make now are not saved. Copy your text to keep it."}
		</p>
	);
}
