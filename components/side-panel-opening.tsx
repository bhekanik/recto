"use client";

import { SidePanelClose, SidePanelFrame } from "@/components/side-panel-frame";
import { EditorLoading } from "@/components/workspace/editor-loading";
import { useHeldKeys } from "@/lib/loading/use-held-keys";
import { studioPanels } from "@/lib/studio/load";

type SidePanelOpeningProps = {
	isTask: boolean;
	takesFocus: boolean;
	onClose: () => void;
};

export function SidePanelOpening({
	isTask,
	takesFocus,
	onClose,
}: SidePanelOpeningProps) {
	return (
		<SidePanelFrame isTask={isTask} onClose={onClose}>
			<div className="flex h-10 shrink-0 items-center border-b border-[var(--color-line)] px-[var(--space-2)]">
				<SidePanelClose onClose={onClose} />
			</div>
			<EditorLoading load={studioPanels.load} />
			{takesFocus && <HeldKeys onCancel={onClose} />}
		</SidePanelFrame>
	);
}

function HeldKeys({ onCancel }: { onCancel: () => void }) {
	useHeldKeys(studioPanels.load, (reason) => {
		if (reason === "escape") onCancel();
	});
	return null;
}
