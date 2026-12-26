"use client";

import {
	Archive,
	Flag,
	History,
	Lightbulb,
	ListTree,
	type LucideIcon,
	MessageSquare,
	SpellCheck,
	X,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SideTool } from "@/lib/studio/settings-schema";
import { cn } from "@/lib/utils";

const TOOL: Record<SideTool, { label: string; icon: LucideIcon }> = {
	outline: { label: "Outline", icon: ListTree },
	notes: { label: "Notes", icon: Flag },
	overflow: { label: "Overflow", icon: Archive },
	comments: { label: "Comments", icon: MessageSquare },
	history: { label: "History", icon: History },
	check: { label: "Writing check", icon: SpellCheck },
	assist: { label: "Assist", icon: Lightbulb },
};

type SidePanelProps = {
	tool: SideTool | null;
	tools: SideTool[];
	bodies: Partial<Record<SideTool, ReactNode>>;
	task: { title: string; body: ReactNode; onClose: () => void } | null;
	onToolChange: (tool: SideTool) => void;
	onClose: () => void;
};

export function SidePanel({
	tool,
	tools,
	bodies,
	task,
	onToolChange,
	onClose,
}: SidePanelProps) {
	if (!tool && !task) return null;
	const close = task ? task.onClose : onClose;
	const closeButton = (
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label="Close side panel"
			title="Close"
			className="ml-auto text-[var(--color-ink-tertiary)]"
			onClick={close}
		>
			<X aria-hidden />
		</Button>
	);
	return (
		<aside
			aria-label="Side panel"
			className={cn(
				"flex min-h-0 flex-col bg-[var(--color-bg-raised)] md:static md:h-auto md:w-[22rem] md:shrink-0 md:border-t-0 md:border-l md:border-[var(--color-line)]",
				task
					? "h-1/2 shrink-0 border-t border-[var(--color-line)]"
					: "absolute inset-0 z-20",
			)}
			onKeyDown={(event) => {
				if (event.key !== "Escape" || event.defaultPrevented) return;
				event.preventDefault();
				event.stopPropagation();
				close();
			}}
		>
			{task ? (
				<>
					<div className="flex h-10 shrink-0 items-center gap-[var(--space-2)] border-b border-[var(--color-line)] px-[var(--space-2)] pl-[var(--space-4)]">
						<h2 className="text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-primary)]">
							{task.title}
						</h2>
						{closeButton}
					</div>
					<div className="min-h-0 flex-1">{task.body}</div>
				</>
			) : tool ? (
				<Tabs
					value={tool}
					onValueChange={(value) => onToolChange(value as SideTool)}
					className="flex min-h-0 flex-1 flex-col gap-0"
				>
					<div className="flex h-10 shrink-0 items-center border-b border-[var(--color-line)] px-[var(--space-2)]">
						<TabsList
							variant="line"
							aria-label="Side tools"
							className="h-7 gap-0.5 p-0"
						>
							{tools.map((id) => {
								const { label, icon: Icon } = TOOL[id];
								const active = id === tool;
								return (
									<TabsTrigger
										key={id}
										value={id}
										aria-label={label}
										title={label}
										className="h-7 min-w-7 flex-none px-1.5 text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)] after:hidden data-active:bg-[var(--color-accent-wash)]! data-active:text-[var(--color-ink-primary)]"
									>
										<Icon aria-hidden />
										{active && label}
									</TabsTrigger>
								);
							})}
						</TabsList>
						{closeButton}
					</div>
					<TabsContent
						key={tool}
						value={tool}
						className="min-h-0 flex-1 overflow-y-auto"
					>
						{bodies[tool]}
					</TabsContent>
				</Tabs>
			) : null}
		</aside>
	);
}
