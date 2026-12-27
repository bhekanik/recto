"use client";

import { useState } from "react";

import { SidePanelClose, SidePanelFrame } from "@/components/side-panel-frame";
import { EditorLoading } from "@/components/workspace/editor-loading";
import { usePendingSurface } from "@/lib/loading/use-pending-surface";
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
	const [attempt, setAttempt] = useState(1);
	return (
		<SidePanelFrame isTask={isTask} onClose={onClose}>
			<div className="flex h-10 shrink-0 items-center border-b border-[var(--color-line)] px-[var(--space-2)]">
				<SidePanelClose onClose={onClose} />
			</div>
			<EditorLoading
				load={studioPanels.load}
				onRetry={() => setAttempt((last) => last + 1)}
			/>
			{takesFocus && <HeldFocus key={attempt} onCancel={onClose} />}
		</SidePanelFrame>
	);
}

function HeldFocus({ onCancel }: { onCancel: () => void }) {
	const ref = usePendingSurface({
		load: studioPanels.load,
		onEnd: (reason) => {
			if (reason === "escape") onCancel();
		},
	});
	return <div ref={ref} role="status" tabIndex={-1} className="outline-none" />;
}
