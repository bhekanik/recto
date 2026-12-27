"use client";

import { Button } from "@/components/ui/button";
import { PopoverContent } from "@/components/ui/popover";
import { ACTIONS, type ActionId } from "@/lib/keyboard/actions";

const ITEMS: ActionId[] = [
	"copy-rich",
	"copy-markdown",
	"export-docx",
	"export-md",
	"export-html",
];

export type ShareMenuActions = {
	canShare: boolean;
	onRun: (id: ActionId) => void;
};

export function ShareMenuContent({
	canShare,
	onRun,
	onClose,
}: ShareMenuActions & { onClose: () => void }) {
	const ids: ActionId[] = canShare ? ["manage-sharing", ...ITEMS] : ITEMS;
	return (
		<PopoverContent
			align="end"
			aria-label="Share and export"
			className="w-64 gap-0.5 border border-[var(--color-line)] bg-[var(--color-bg-raised)] p-1"
		>
			{ids.map((id) => (
				<Button
					key={id}
					variant="ghost"
					size="sm"
					className="justify-start font-normal"
					onClick={() => {
						onRun(id);
						onClose();
					}}
				>
					{ACTIONS.find((action) => action.id === id)?.label}
				</Button>
			))}
		</PopoverContent>
	);
}
