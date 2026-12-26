"use client";

import { CircleUserRound } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import {
	MAC_APP_DOWNLOAD_URL,
	MAC_APP_REQUIREMENTS,
} from "@/lib/handoff/mac-app";

type AccountMenuProps = {
	isMac: boolean;
	onOpenInMacApp?: () => void;
	onSignOut: () => void;
	onDeleteAccount: () => void;
};

export function AccountMenu({
	isMac,
	onOpenInMacApp,
	onSignOut,
	onDeleteAccount,
}: AccountMenuProps) {
	const [open, setOpen] = useState(false);
	const run = (action: () => void) => () => {
		setOpen(false);
		action();
	};
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={<Button variant="ghost" size="icon-sm" />}
				aria-label="Account"
				title="Account"
				className="text-[var(--color-ink-tertiary)]"
			>
				<CircleUserRound aria-hidden />
			</PopoverTrigger>
			<PopoverContent
				align="end"
				aria-label="Account"
				className="w-60 gap-0.5 border border-[var(--color-line)] bg-[var(--color-bg-raised)] p-1"
			>
				{onOpenInMacApp && (
					<Button
						variant="ghost"
						size="sm"
						className="justify-start font-normal"
						onClick={run(onOpenInMacApp)}
					>
						Open in Recto app
					</Button>
				)}
				{isMac && (
					<Button
						variant="ghost"
						size="sm"
						nativeButton={false}
						className="h-auto flex-col items-start gap-0 py-1 font-normal"
						render={
							// biome-ignore lint/a11y/useAnchorContent: Button supplies the link text
							<a href={MAC_APP_DOWNLOAD_URL} onClick={() => setOpen(false)} />
						}
					>
						Download Recto for Mac
						<span className="text-xs text-[var(--color-ink-tertiary)]">
							{MAC_APP_REQUIREMENTS}
						</span>
					</Button>
				)}
				<Button
					variant="ghost"
					size="sm"
					className="justify-start font-normal"
					onClick={run(onSignOut)}
				>
					Sign out
				</Button>
				<Button
					variant="ghost"
					size="sm"
					className="justify-start font-normal text-[var(--color-danger)] hover:text-[var(--color-danger)]"
					onClick={run(onDeleteAccount)}
				>
					Delete account…
				</Button>
			</PopoverContent>
		</Popover>
	);
}
