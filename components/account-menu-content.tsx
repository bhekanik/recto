"use client";

import { Button } from "@/components/ui/button";
import { PopoverContent } from "@/components/ui/popover";
import {
	MAC_APP_DOWNLOAD_URL,
	MAC_APP_REQUIREMENTS,
} from "@/lib/handoff/mac-app";

export type AccountMenuActions = {
	isMac: boolean;
	onOpenInMacApp?: () => void;
	onSignOut: () => void;
	onDeleteAccount: () => void;
};

export function AccountMenuContent({
	isMac,
	onOpenInMacApp,
	onSignOut,
	onDeleteAccount,
	onClose,
}: AccountMenuActions & { onClose: () => void }) {
	const run = (action: () => void) => () => {
		onClose();
		action();
	};
	return (
		<PopoverContent
			align="end"
			aria-label="Account"
			className="w-60 gap-0.5 border border-[var(--color-line)] bg-[var(--color-bg-raised)] p-1"
		>
			<Button
				variant="ghost"
				size="sm"
				nativeButton={false}
				className="justify-start font-normal"
				render={
					<a
						href="/local"
						target="_blank"
						rel="noopener noreferrer"
						onClick={onClose}
					>
						Open local Markdown file
					</a>
				}
			/>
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
						<a href={MAC_APP_DOWNLOAD_URL} onClick={onClose} />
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
	);
}
