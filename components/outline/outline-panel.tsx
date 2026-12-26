"use client";

type OutlineHeadingItem = { text: string; depth: number; index: number };

type OutlinePanelProps = {
	headings: OutlineHeadingItem[];
	/** Headings whose section holds an open writing flag. */
	flaggedHeadings?: Set<number>;
	onJumpToHeading: (index: number) => void;
};

export function OutlinePanel({
	headings,
	flaggedHeadings,
	onJumpToHeading,
}: OutlinePanelProps) {
	return (
		<div className="px-[var(--space-2)] py-[var(--space-2)]">
			{headings.length === 0 ? (
				<p className="px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
					No headings yet. Start a line with # to add one.
				</p>
			) : (
				<ul className="flex flex-col">
					{headings.map((h) => (
						<li key={h.index} className="recto-item flex items-center">
							<button
								type="button"
								style={{ paddingInlineStart: `${h.depth * 16 - 8}px` }}
								onClick={() => onJumpToHeading(h.index)}
								className="flex min-w-0 flex-1 items-center gap-[var(--space-2)] px-[var(--space-2)] py-1.5 text-left text-[length:var(--text-ui-sm)]"
							>
								<span className="min-w-0 flex-1 truncate text-[var(--color-ink-secondary)]">
									{h.text || "(untitled heading)"}
								</span>
								{flaggedHeadings?.has(h.index) && (
									<span
										role="img"
										aria-label="Has notes"
										title="Has notes"
										className="size-1.5 shrink-0 rounded-full bg-[var(--color-warning)]"
									/>
								)}
								<span className="shrink-0 text-[0.6875rem] text-[var(--color-ink-tertiary)]">
									H{h.depth}
								</span>
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
