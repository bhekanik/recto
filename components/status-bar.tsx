"use client";

import { Eye, FileCode, Keyboard, Type } from "lucide-react";

import { GoalPopover } from "@/components/goal-popover";
import { type ActionId, withShortcut } from "@/lib/keyboard/actions";
import { formatReadingTime } from "@/lib/markdown";
import { MODE_RING, type Mode, modeToLabel } from "@/lib/modes/types";
import type { GoalProgress } from "@/lib/stats/streak";
import type {
	GoalStyle,
	StudioSettingsApi,
} from "@/lib/studio/use-studio-settings";
import type { SyncStatus } from "@/lib/sync/use-document-sync";
import { cn } from "@/lib/utils";

const MODE_ACTION: Record<Mode, ActionId> = {
	rich: "mode-rich",
	raw: "mode-raw",
	vim: "mode-vim",
	preview: "mode-preview",
};

const MODE_ICON: Record<Mode, typeof Type> = {
	rich: Type,
	raw: FileCode,
	vim: Keyboard,
	preview: Eye,
};

export type StatusBarProps = {
	display?: React.ReactNode;
	/** False until the text is here, so the bar makes no claim about it. */
	isOpened: boolean;
	mode: Mode;
	onModeChange: (mode: Mode) => void;
	syncStatus: SyncStatus;
	onShowBlocked?: () => void;
	suggestions: { count: number | "checking" | "failed" } | null;
	onOpenWritingCheck: () => void;
	wordCount: number;
	readingMinutes: number;
	sessionWords: number;
	todayWords: number | null;
	streakDays: number | null;
	goalProgress: GoalProgress;
	goalTarget: number;
	goalLabel: string;
	goalOpen: boolean;
	onGoalOpenChange: (open: boolean) => void;
	goalSettings: Pick<
		StudioSettingsApi,
		| "wordGoalTarget"
		| "setWordGoalTarget"
		| "dailyGoalTarget"
		| "setDailyGoalTarget"
		| "wordGoalKind"
		| "setWordGoalKind"
		| "goalScope"
		| "setGoalScope"
		| "goalStyle"
		| "setGoalStyle"
	>;
};

function formatWords(count: number): string {
	return `${count.toLocaleString()} ${count === 1 ? "word" : "words"}`;
}

const SYNC: Record<SyncStatus, { label: string; dot: string; text: string }> = {
	idle: {
		label: "Saved",
		dot: "bg-[var(--color-success)]",
		text: "text-[var(--color-ink-tertiary)]",
	},
	saving: {
		label: "Saving",
		dot: "animate-pulse bg-[var(--color-ink-tertiary)] motion-reduce:animate-none",
		text: "text-[var(--color-ink-tertiary)]",
	},
	saved: {
		label: "Saved",
		dot: "bg-[var(--color-success)]",
		text: "text-[var(--color-ink-tertiary)]",
	},
	unsynced: {
		label: "Unsynced",
		dot: "bg-[var(--color-warning)]",
		text: "text-[var(--color-warning)]",
	},
	unresolved: {
		label: "Not synced",
		dot: "bg-[var(--color-danger)]",
		text: "text-[var(--color-danger)]",
	},
};

function SyncIndicator({
	status,
	onShowBlocked,
}: {
	status: SyncStatus;
	onShowBlocked?: () => void;
}) {
	const { label, dot, text } = SYNC[status];
	const body = (
		<>
			<span aria-hidden className={cn("size-1.5 rounded-full", dot)} />
			<span className="min-w-[3.25rem]">{label}</span>
		</>
	);
	const className = cn("flex h-6 items-center gap-[var(--space-2)]", text);
	if (onShowBlocked) {
		return (
			<button
				type="button"
				className={cn(className, "underline decoration-dotted")}
				onClick={onShowBlocked}
				title="A change couldn't be saved. Open the details to try again or discard it."
			>
				{body}
			</button>
		);
	}
	return <span className={className}>{body}</span>;
}

function ModeSwitcher({
	mode,
	onModeChange,
}: Pick<StatusBarProps, "mode" | "onModeChange">) {
	return (
		<div role="toolbar" aria-label="Writing view" className="flex items-center">
			{MODE_RING.map((id) => {
				const Icon = MODE_ICON[id];
				const active = mode === id;
				return (
					<button
						key={id}
						type="button"
						aria-pressed={active}
						aria-label={modeToLabel(id)}
						title={withShortcut(modeToLabel(id), MODE_ACTION[id])}
						onClick={() => onModeChange(id)}
						className={cn(
							"flex h-6 min-w-7 items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 transition-colors duration-[var(--motion-instant)]",
							active
								? "bg-[var(--color-accent-wash)] text-[var(--color-ink-primary)]"
								: "text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink-secondary)]",
						)}
					>
						<Icon aria-hidden className="size-[14px]" />
						{active && (
							<span className="hidden sm:inline">{modeToLabel(id)}</span>
						)}
					</button>
				);
			})}
		</div>
	);
}

function GoalIndicator({
	style,
	progress,
}: {
	style: GoalStyle;
	progress: GoalProgress;
}) {
	const fill = progress.met ? "var(--color-success)" : "var(--color-accent)";
	if (style === "bar") {
		return (
			<span
				aria-hidden
				className="block h-[5px] w-10 overflow-hidden rounded-full bg-[var(--color-line)]"
			>
				<span
					className="block h-full rounded-full transition-[width] duration-[var(--motion-base)]"
					style={{
						width: `${Math.round(progress.ratio * 100)}%`,
						backgroundColor: fill,
					}}
				/>
			</span>
		);
	}
	const radius = 5;
	const circumference = 2 * Math.PI * radius;
	return (
		<svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14">
			<circle
				cx="7"
				cy="7"
				r={radius}
				fill="none"
				stroke="var(--color-line)"
				strokeWidth="2"
			/>
			<circle
				cx="7"
				cy="7"
				r={radius}
				fill="none"
				stroke={fill}
				strokeWidth="2"
				strokeLinecap="round"
				strokeDasharray={circumference}
				strokeDashoffset={circumference * (1 - progress.ratio)}
				transform="rotate(-90 7 7)"
				style={{ transition: "stroke-dashoffset var(--motion-base)" }}
			/>
		</svg>
	);
}

const NOT_LOADED = "Not loaded";

export function StatusBar({
	display,
	isOpened,
	mode,
	onModeChange,
	syncStatus,
	onShowBlocked,
	suggestions,
	onOpenWritingCheck,
	wordCount,
	readingMinutes,
	sessionWords,
	todayWords,
	streakDays,
	goalProgress,
	goalTarget,
	goalLabel,
	goalOpen,
	onGoalOpenChange,
	goalSettings,
}: StatusBarProps) {
	const words = formatWords(wordCount);
	const summary = [
		["This session", formatWords(sessionWords)],
		["Today", todayWords === null ? NOT_LOADED : formatWords(todayWords)],
		["Days in a row", streakDays?.toLocaleString() ?? NOT_LOADED],
		["Reading time", formatReadingTime(readingMinutes)],
	];
	return (
		<footer className="flex h-8 shrink-0 items-center justify-between gap-[var(--space-3)] border-t border-[var(--color-line)] bg-[var(--color-bg-raised)] px-[var(--space-3)] text-[length:var(--text-ui-sm)] leading-[var(--leading-ui-sm)] text-[var(--color-ink-tertiary)]">
			<ModeSwitcher mode={mode} onModeChange={onModeChange} />
			<div className="flex items-center gap-[var(--space-3)]">
				{display}
				{isOpened && suggestions && (
					<button
						type="button"
						className="hidden h-6 items-center rounded-[var(--radius-sm)] px-1.5 tabular-nums transition-colors duration-[var(--motion-instant)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-ink-secondary)] sm:flex"
						title={withShortcut("Writing check", "writing-check")}
						onClick={onOpenWritingCheck}
					>
						{suggestions.count === "failed"
							? "Writing check failed"
							: suggestions.count === "checking"
								? "Checking"
								: `${suggestions.count.toLocaleString()} ${suggestions.count === 1 ? "issue" : "issues"}`}
					</button>
				)}
				{isOpened && (
					<GoalPopover
						open={goalOpen}
						onOpenChange={onGoalOpenChange}
						triggerLabel={
							goalLabel
								? `${words}. ${goalLabel}`
								: `${words}. Word goal and progress`
						}
						triggerClassName="flex h-6 items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 tabular-nums transition-colors duration-[var(--motion-instant)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-ink-secondary)]"
						summary={
							<dl className="flex flex-col gap-[var(--space-1)] border-b border-[var(--color-line)] pb-[var(--space-3)] text-[length:var(--text-ui-sm)]">
								{summary.map(([label, value]) => (
									<div key={label} className="flex justify-between">
										<dt className="text-[var(--color-ink-tertiary)]">
											{label}
										</dt>
										<dd className="tabular-nums">{value}</dd>
									</div>
								))}
							</dl>
						}
						wordGoalTarget={goalSettings.wordGoalTarget}
						onWordGoalTargetChange={goalSettings.setWordGoalTarget}
						dailyGoalTarget={goalSettings.dailyGoalTarget}
						onDailyGoalTargetChange={goalSettings.setDailyGoalTarget}
						wordGoalKind={goalSettings.wordGoalKind}
						onWordGoalKindChange={goalSettings.setWordGoalKind}
						goalScope={goalSettings.goalScope}
						onGoalScopeChange={goalSettings.setGoalScope}
						goalStyle={goalSettings.goalStyle}
						onGoalStyleChange={goalSettings.setGoalStyle}
					>
						{goalTarget > 0 && (
							<GoalIndicator
								style={goalSettings.goalStyle}
								progress={goalProgress}
							/>
						)}
						{words}
					</GoalPopover>
				)}
				{(isOpened || onShowBlocked) && (
					<SyncIndicator status={syncStatus} onShowBlocked={onShowBlocked} />
				)}
			</div>
		</footer>
	);
}
