"use client";

import { useState } from "react";

import { LazyDialog } from "@/components/lazy-dialog";
import { StatusBar, type StatusBarProps } from "@/components/status-bar";
import { studioDialogs } from "@/lib/studio/load";
import { syncIndicatorProps } from "@/lib/sync/sync-indicator";
import type { DocumentSyncState } from "@/lib/workspace/workspace-context";

type SyncStatusBarProps = Omit<
	StatusBarProps,
	"isOpened" | "syncStatus" | "onShowBlocked"
> & {
	/** The active document is the only source of sync state and actions. */
	sync: Pick<
		DocumentSyncState,
		| "markdown"
		| "syncStatus"
		| "hasPendingWrites"
		| "blockedWrite"
		| "retryBlockedWrite"
		| "resolveBlockedWrite"
	>;
};

/** Keep the indicator and its dialog wired to the same document state. */
export function SyncStatusBar({ sync, ...statusBarProps }: SyncStatusBarProps) {
	const [dialogOpen, setDialogOpen] = useState(false);
	const { syncStatus, blocked } = syncIndicatorProps(sync);
	const isBlockedShown = dialogOpen && sync.blockedWrite !== null;

	return (
		<>
			<StatusBar
				{...statusBarProps}
				isOpened={sync.markdown !== null}
				syncStatus={syncStatus}
				onShowBlocked={blocked ? () => setDialogOpen(true) : undefined}
			/>
			<LazyDialog
				module={studioDialogs}
				open={isBlockedShown}
				onClose={() => setDialogOpen(false)}
			>
				{({ BlockedWriteDialog }) => (
					<BlockedWriteDialog
						blocked={sync.blockedWrite}
						open={isBlockedShown}
						onOpenChange={setDialogOpen}
						onRetry={sync.retryBlockedWrite}
						onDiscard={sync.resolveBlockedWrite}
					/>
				)}
			</LazyDialog>
		</>
	);
}
