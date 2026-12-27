"use client";

import { LazyDialog } from "@/components/lazy-dialog";
import { studioDialogs } from "@/lib/studio/load";
import type { UseFlagsResult } from "@/lib/studio/use-flags";

type FlagNoteProps = {
	flags: Pick<
		UseFlagsResult,
		"draft" | "writeNote" | "saveNote" | "closeDraft" | "discardDraft"
	>;
};

export function FlagNote({
	flags: { draft, writeNote, saveNote, closeDraft, discardDraft },
}: FlagNoteProps) {
	return (
		<LazyDialog
			module={studioDialogs}
			open={draft !== null}
			onClose={() => draft && closeDraft(draft.id)}
			onFailed={() => draft && discardDraft(draft.id)}
		>
			{({ FlagNoteField }) =>
				draft && (
					<FlagNoteField
						key={draft.id}
						draft={draft}
						onWrite={writeNote}
						onSave={saveNote}
						onClose={closeDraft}
					/>
				)
			}
		</LazyDialog>
	);
}
