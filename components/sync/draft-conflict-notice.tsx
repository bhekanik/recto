"use client";

import { Button } from "@/components/ui/button";
import type { DraftConflict } from "@/lib/history/draft-lineage";
import { cn } from "@/lib/utils";

type DraftConflictNoticeProps = {
	conflict: DraftConflict | null;
	onCompare: (nodeId: string) => void;
	onDismiss: () => void;
};

export function DraftConflictNotice({
	conflict,
	onCompare,
	onDismiss,
}: DraftConflictNoticeProps) {
	return (
		<div
			className={cn(
				conflict &&
					"flex shrink-0 flex-wrap items-center gap-x-[var(--space-3)] gap-y-[var(--space-1)] border-b border-[var(--color-line)] bg-[var(--color-bg-app)] px-[var(--space-4)] py-[var(--space-2)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-primary)]",
			)}
		>
			<p
				role="status"
				className={cn(conflict && "min-w-0 flex-1 basis-60 text-pretty")}
			>
				{conflict?.kind === "in-history" &&
					"Newer text from another window or device is on screen. Text you hadn't synced is in History."}
				{conflict?.kind === "restored" &&
					"Your unsynced text is back. Undo shows the version that was saved."}
			</p>
			{conflict && (
				<div className="flex shrink-0 items-center gap-[var(--space-2)]">
					{conflict.kind === "in-history" && (
						<Button
							variant="outline"
							size="sm"
							onClick={() => onCompare(conflict.nodeId)}
						>
							Compare
						</Button>
					)}
					<Button variant="ghost" size="sm" onClick={onDismiss}>
						Dismiss
					</Button>
				</div>
			)}
		</div>
	);
}
