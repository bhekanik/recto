"use client";

import { Share } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { ACTIONS, type ActionId } from "@/lib/keyboard/actions";

const ITEMS: ActionId[] = [
	"copy-rich",
	"copy-markdown",
	"export-docx",
	"export-md",
	"export-html",
];

type ShareMenuProps = {
	canShare: boolean;
	onRun: (id: ActionId) => void;
};

export function ShareMenu({ canShare, onRun }: ShareMenuProps) {
	const [open, setOpen] = useState(false);
	const ids: ActionId[] = canShare ? ["manage-sharing", ...ITEMS] : ITEMS;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={<Button variant="ghost" size="icon-sm" />}
				aria-label="Share and export"
				title="Share and export"
				className="text-[var(--color-ink-tertiary)]"
			>
				<Share aria-hidden />
			</PopoverTrigger>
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
							setOpen(false);
						}}
					>
						{ACTIONS.find((action) => action.id === id)?.label}
					</Button>
				))}
			</PopoverContent>
		</Popover>
	);
}
