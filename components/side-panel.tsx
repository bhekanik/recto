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
} from "lucide-react";
import { Component, isValidElement, type ReactNode } from "react";

import { SidePanelClose, SidePanelFrame } from "@/components/side-panel-frame";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SideTool } from "@/lib/studio/settings-schema";

const TOOL: Record<SideTool, { label: string; icon: LucideIcon }> = {
	outline: { label: "Outline", icon: ListTree },
	notes: { label: "Notes", icon: Flag },
	overflow: { label: "Overflow", icon: Archive },
	comments: { label: "Comments", icon: MessageSquare },
	history: { label: "History", icon: History },
	check: { label: "Writing check", icon: SpellCheck },
	assist: { label: "Assist", icon: Lightbulb },
};

type PanelFaultBoundaryProps = { label: string; children: ReactNode };

class PanelFaultBoundary extends Component<
	PanelFaultBoundaryProps,
	{ hasFault: boolean }
> {
	state = { hasFault: false };

	static getDerivedStateFromError() {
		return { hasFault: true };
	}

	render() {
		if (!this.state.hasFault) return this.props.children;
		return (
			<div
				role="alert"
				className="flex flex-col items-center gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-6)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]"
			>
				<p>{this.props.label} couldn’t open. Your draft is still here.</p>
				<Button
					variant="outline"
					size="sm"
					onClick={() => this.setState({ hasFault: false })}
				>
					Try again
				</Button>
			</div>
		);
	}
}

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
	const body = task ? task.body : tool && bodies[tool];
	const guarded = (label: string) => (
		<PanelFaultBoundary
			key={isValidElement(body) ? body.key : null}
			label={label}
		>
			{body}
		</PanelFaultBoundary>
	);
	return (
		<SidePanelFrame isTask={task !== null} onClose={close}>
			{task ? (
				<>
					<div className="flex h-10 shrink-0 items-center gap-[var(--space-2)] border-b border-[var(--color-line)] px-[var(--space-2)] pl-[var(--space-4)]">
						<h2 className="text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-primary)]">
							{task.title}
						</h2>
						<SidePanelClose onClose={close} />
					</div>
					<div className="min-h-0 flex-1">{guarded(task.title)}</div>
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
						<SidePanelClose onClose={close} />
					</div>
					<TabsContent
						key={tool}
						value={tool}
						className="min-h-0 flex-1 overflow-y-auto"
					>
						{guarded(TOOL[tool].label)}
					</TabsContent>
				</Tabs>
			) : null}
		</SidePanelFrame>
	);
}
