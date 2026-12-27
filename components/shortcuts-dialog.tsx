"use client";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ACTIONS, SECTION_ORDER, shortcutHint } from "@/lib/keyboard/actions";

type ShortcutsDialogProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
};

const SECTIONS = SECTION_ORDER.map((section) => ({
	section,
	actions: ACTIONS.filter(
		(action) => action.section === section && shortcutHint(action),
	),
})).filter(({ actions }) => actions.length > 0);

export function ShortcutsDialog({ open, onOpenChange }: ShortcutsDialogProps) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[80dvh] flex-col border border-[var(--color-line)] sm:max-w-2xl">
				<DialogTitle>Keyboard shortcuts</DialogTitle>
				<section
					aria-label="All shortcuts"
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area must be reachable by keyboard
					tabIndex={0}
					className="min-h-0 columns-1 gap-[var(--space-6)] overflow-y-auto outline-none sm:columns-2"
				>
					{SECTIONS.map(({ section, actions }) => (
						<div
							key={section}
							className="mb-[var(--space-4)] break-inside-avoid"
						>
							<h3 className="mb-[var(--space-1)] text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-tertiary)]">
								{section}
							</h3>
							<dl className="flex flex-col">
								{actions.map((action) => (
									<div
										key={action.id}
										className="flex min-h-7 items-center justify-between gap-[var(--space-3)]"
									>
										<dt>{action.label}</dt>
										<dd>
											<kbd className="recto-kbd inline!">
												{shortcutHint(action)}
											</kbd>
										</dd>
									</div>
								))}
							</dl>
						</div>
					))}
				</section>
			</DialogContent>
		</Dialog>
	);
}
