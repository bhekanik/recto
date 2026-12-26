"use client";

import { useState } from "react";

import { QueryFailed } from "@/components/query-failed";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { OverflowNotes } from "@/lib/overflow/use-overflow-notes";

type OverflowPanelProps = {
	notes: OverflowNotes;
	/** Move the selected notes into the draft at its caret. */
	onMoveIntoDraft: (from: number, text: string) => void;
};

const STATUS_LABEL = {
	loading: "Loading…",
	saved: "Saved",
	unsaved: "Saving soon",
	saving: "Saving…",
	error: "Not saved",
	conflict: "Changed elsewhere",
} as const;

/** Spare passages, links and outlines that are not part of the text. */
export function OverflowPanel({ notes, onMoveIntoDraft }: OverflowPanelProps) {
	const [showOther, setShowOther] = useState(false);
	return (
		<div className="flex h-full flex-col">
			<p className="px-[var(--space-4)] pt-[var(--space-3)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
				Spare passages for this document. They stay out of the draft and
				exports.{" "}
				<span className="recto-key-hint">
					Select one and press Ctrl+Return to move it to the caret.
				</span>
			</p>
			<div className="flex min-h-0 flex-1 flex-col px-[var(--space-4)] py-[var(--space-3)]">
				<Textarea
					aria-label="Overflow notes"
					className="min-h-0 flex-1 resize-none font-mono text-[length:var(--text-ui-sm)]"
					value={notes.text}
					disabled={notes.status === "loading"}
					onChange={(event) => notes.setText(event.target.value)}
					onKeyDown={(event) => {
						if (
							event.key !== "Enter" ||
							!event.ctrlKey ||
							event.metaKey ||
							event.altKey
						)
							return;
						const area = event.currentTarget;
						if (area.selectionStart === area.selectionEnd) return;
						event.preventDefault();
						onMoveIntoDraft(
							area.selectionStart,
							area.value.slice(area.selectionStart, area.selectionEnd),
						);
					}}
				/>
			</div>
			{notes.retryLoad && (
				<div className="px-[var(--space-4)] pb-[var(--space-3)]">
					<QueryFailed onRetry={notes.retryLoad}>
						These notes did not load.
					</QueryFailed>
				</div>
			)}
			{notes.conflict && (
				<div className="px-[var(--space-4)] pb-[var(--space-3)]">
					<Alert>
						<AlertDescription className="flex flex-col gap-[var(--space-2)]">
							<span>
								Overflow changed in another window or device. Both copies are
								kept until you choose.
							</span>
							<Button
								variant="ghost"
								size="sm"
								onClick={() => setShowOther((value) => !value)}
							>
								{showOther ? "Hide other copy" : "View other copy"}
							</Button>
							{showOther && (
								<pre className="max-h-40 overflow-auto whitespace-pre-wrap text-[length:var(--text-ui-sm)]">
									{notes.conflict.markdown}
								</pre>
							)}
							<div className="flex gap-[var(--space-2)]">
								<Button size="sm" onClick={() => void notes.resolve(true)}>
									Keep this copy
								</Button>
								<Button
									size="sm"
									variant="outline"
									onClick={() => void notes.resolve(false)}
								>
									Use other copy
								</Button>
							</div>
						</AlertDescription>
					</Alert>
				</div>
			)}
			<div className="flex items-center justify-between gap-[var(--space-2)] border-t border-[var(--color-line)] px-[var(--space-4)] py-[var(--space-2)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
				<span role="status">
					{notes.retryLoad
						? "Not loaded"
						: (notes.error ?? STATUS_LABEL[notes.status])}
				</span>
				{notes.status === "error" && (
					<Button variant="ghost" size="sm" onClick={() => void notes.flush()}>
						Retry saving
					</Button>
				)}
			</div>
		</div>
	);
}
