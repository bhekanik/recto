"use client";

import {
	type ComponentProps,
	cloneElement,
	type ReactElement,
	type ReactNode,
	useRef,
	useState,
} from "react";

import { PendingDialog } from "@/components/lazy-dialog";
import { useLazyModule } from "@/lib/loading/lazy-module";
import { studioMenus } from "@/lib/studio/load";

type StudioMenus = NonNullable<ReturnType<typeof studioMenus.get>>;

type LazyPopoverProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	trigger: ReactElement<ComponentProps<"button">>;
	children: (menus: StudioMenus) => ReactNode;
};

export function LazyPopover({
	open,
	onOpenChange,
	trigger,
	children,
}: LazyPopoverProps) {
	const menus = useLazyModule(studioMenus);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [hasOpened, setHasOpened] = useState(false);
	if (menus && open && !hasOpened) setHasOpened(true);

	if (menus && hasOpened) {
		return (
			<menus.Popover open={open} onOpenChange={onOpenChange}>
				<menus.PopoverTrigger render={trigger} />
				{children(menus)}
			</menus.Popover>
		);
	}
	return (
		<>
			{cloneElement(trigger, {
				ref: triggerRef,
				"aria-expanded": open,
				"aria-haspopup": "dialog",
				onClick: () => onOpenChange(!open),
			})}
			{open && (
				<PendingDialog
					load={studioMenus.load}
					menuTrigger={triggerRef}
					onClose={() => onOpenChange(false)}
				/>
			)}
		</>
	);
}
