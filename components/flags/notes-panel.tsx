"use client";

import { Check, Flag as FlagIcon, Pin, PinOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ACTIONS, shortcutHint } from "@/lib/keyboard/actions";
import type { Flag } from "@/lib/markdown/flags";

const addFlagAction = ACTIONS.find((action) => action.id === "add-flag");
const ADD_FLAG_CHORD = addFlagAction ? shortcutHint(addFlagAction) : "";

type NotesPanelProps = {
	canPin?: boolean;
	pinned: boolean;
	onTogglePin: () => void;
	flags: Flag[];
	onGoTo: (index: number) => void;
	onResolve: (index: number) => void;
};

/** The writer's flags in document order. */
export function NotesPanel({
	canPin = true,
	pinned,
	onTogglePin,
	flags,
	onGoTo,
	onResolve,
}: NotesPanelProps) {
	return (
		<div className="px-[var(--space-2)] py-[var(--space-2)]">
			{canPin && (
				<Button
					variant="ghost"
					size="sm"
					aria-pressed={pinned}
					className="aria-pressed:bg-[var(--color-accent-wash)] aria-pressed:text-[var(--color-ink-primary)]"
					onClick={onTogglePin}
				>
					{pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}Keep notes open
				</Button>
			)}
			{flags.length === 0 ? (
				<p className="px-[var(--space-2)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
					Nothing flagged. Press {ADD_FLAG_CHORD} while writing to leave a note
					at the caret and keep going.
				</p>
			) : (
				<ul className="flex flex-col gap-[var(--space-1)]">
					{flags.map((flag, index) => (
						<li
							key={flag.from}
							className="recto-item group flex items-start gap-[var(--space-1)]"
						>
							<button
								type="button"
								onClick={() => onGoTo(index)}
								title="Go to this flag"
								className="flex min-w-0 flex-1 items-start gap-[var(--space-2)] px-[var(--space-2)] py-1.5 text-left text-[length:var(--text-ui-sm)]"
							>
								<FlagIcon
									aria-hidden
									className="mt-0.5 size-3.5 shrink-0 text-[var(--color-warning)]"
								/>
								<span
									className={
										flag.note
											? "min-w-0 flex-1 text-[var(--color-ink-primary)]"
											: "min-w-0 flex-1 italic text-[var(--color-ink-tertiary)]"
									}
								>
									{flag.note || "No note"}
								</span>
							</button>
							<Button
								variant="ghost"
								size="icon-sm"
								onClick={() => onResolve(index)}
								aria-label={`Resolve flag${flag.note ? `: ${flag.note}` : ""}`}
								title="Resolve (remove the flag)"
							>
								<Check aria-hidden />
							</Button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
