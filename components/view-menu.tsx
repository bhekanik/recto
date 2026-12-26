"use client";

import { Minus, Plus } from "lucide-react";
import { useId, useState } from "react";

import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ACTIONS, type ActionId, shortcutHint } from "@/lib/keyboard/actions";
import {
	APPEARANCES,
	READING_SCALE_MAX,
	READING_SCALE_MIN,
	type StudioSettingsApi,
	THEMES,
} from "@/lib/studio/use-studio-settings";

type ViewMenuProps = {
	settings: StudioSettingsApi;
	darkPalettes: boolean;
	styleCheck: { count: number | null } | null;
	statusVisible: boolean;
	zen: boolean;
	canSplit: boolean;
	onRun: (id: ActionId) => void;
};

const CHECKS = [
	{ id: "passive", action: "toggle-lint-passive", label: "Passive voice" },
	{
		id: "readability",
		action: "toggle-lint-readability",
		label: "Hard-to-read sentences",
	},
	{ id: "adverb", action: "toggle-lint-adverb", label: "Adverbs" },
	{ id: "weasel", action: "toggle-lint-weasel", label: "Wordy or vague" },
] as const;

function hint(id: ActionId): string {
	const def = ACTIONS.find((action) => action.id === id);
	return def ? shortcutHint(def) : "";
}

function Row({
	label,
	action,
	checked,
	note,
	inset = false,
	onChange,
}: {
	label: string;
	action?: ActionId;
	checked: boolean;
	note?: string;
	inset?: boolean;
	onChange: () => void;
}) {
	const id = useId();
	const chord = action ? hint(action) : "";
	return (
		<div
			className={`flex min-h-7 items-center gap-[var(--space-2)] ${inset ? "pl-[var(--space-4)]" : ""}`}
		>
			<span id={id} className="flex-1 text-[var(--color-ink-primary)]">
				{label}
				{note && (
					<span className="ml-[var(--space-2)] text-[var(--color-ink-tertiary)]">
						{note}
					</span>
				)}
			</span>
			{chord && <kbd className="recto-kbd">{chord}</kbd>}
			<Switch
				aria-labelledby={id}
				checked={checked}
				onCheckedChange={onChange}
			/>
		</div>
	);
}

function Group({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<section className="flex flex-col gap-[var(--space-1)] border-t border-[var(--color-line)] pt-[var(--space-3)] first:border-t-0 first:pt-0">
			<h3 className="mb-[var(--space-1)] text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-tertiary)]">
				{title}
			</h3>
			{children}
		</section>
	);
}

export function ViewMenu({
	settings,
	darkPalettes,
	styleCheck,
	statusVisible,
	zen,
	canSplit,
	onRun,
}: ViewMenuProps) {
	const [open, setOpen] = useState(false);
	const leave = (id: ActionId) => {
		setOpen(false);
		onRun(id);
	};
	const link = (id: ActionId, label: string) => (
		<Button
			variant="ghost"
			size="sm"
			className="-mx-2 justify-between px-2 font-normal"
			onClick={() => leave(id)}
		>
			{label}
			{hint(id) && (
				<kbd className="recto-kbd" aria-hidden>
					{hint(id)}
				</kbd>
			)}
		</Button>
	);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={<Button variant="ghost" size="icon-sm" />}
				aria-label="View options"
				title="View options"
				className="text-[var(--color-ink-tertiary)]"
			>
				<span
					aria-hidden
					className="font-[family-name:var(--font-app-serif)] text-[length:var(--text-ui)]"
				>
					Aa
				</span>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				aria-label="View options"
				className="max-h-[calc(100dvh-4rem)] w-80 max-w-[calc(100vw-1rem)] gap-[var(--space-3)] overflow-y-auto border border-[var(--color-line)] bg-[var(--color-bg-raised)] p-[var(--space-4)] text-[length:var(--text-ui-sm)]"
			>
				<Group title="Page">
					<Segmented
						label="Appearance"
						hideLabel
						value={settings.appearance}
						options={APPEARANCES.map(({ id, label }) => ({ value: id, label }))}
						onChange={settings.setAppearance}
					/>
					{darkPalettes && (
						<Segmented
							label="Colours"
							hideLabel
							value={settings.theme}
							options={THEMES.map(({ id, label }) => ({ value: id, label }))}
							onChange={settings.setTheme}
						/>
					)}
					<Segmented
						label="Typeface"
						hideLabel
						value={settings.readingFont}
						options={[
							{ value: "serif", label: "Serif" },
							{ value: "sans", label: "Sans-serif" },
						]}
						onChange={settings.setReadingFont}
					/>
					<div className="flex min-h-7 items-center gap-[var(--space-1)]">
						<span className="flex-1">Text size</span>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label="Decrease text size"
							disabled={settings.readingScale <= READING_SCALE_MIN}
							onClick={settings.zoomOut}
						>
							<Minus aria-hidden />
						</Button>
						<Button
							variant="ghost"
							size="sm"
							aria-label={`Text size ${Math.round(settings.readingScale * 100)}%. Reset`}
							className="min-w-12 font-normal tabular-nums"
							onClick={settings.zoomReset}
						>
							{Math.round(settings.readingScale * 100)}%
						</Button>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label="Increase text size"
							disabled={settings.readingScale >= READING_SCALE_MAX}
							onClick={settings.zoomIn}
						>
							<Plus aria-hidden />
						</Button>
					</div>
				</Group>

				<Group title="Focus">
					<Row
						label="Full-screen writing"
						action="toggle-focus"
						checked={zen}
						onChange={() => leave("toggle-focus")}
					/>
					<Row
						label="Typewriter scrolling"
						action="toggle-typewriter"
						checked={settings.typewriter}
						onChange={settings.toggleTypewriter}
					/>
					<Row
						label="Dim other text"
						action="toggle-focus-dim"
						checked={settings.focusDim}
						onChange={settings.toggleFocusDim}
					/>
					{settings.focusDim && (
						<Segmented
							label="Keep bright"
							hideLabel
							value={settings.focusDimScope}
							options={[
								{ value: "sentence", label: "This sentence" },
								{ value: "paragraph", label: "This paragraph" },
							]}
							onChange={settings.setFocusDimScope}
						/>
					)}
					<Row
						label="Blur other text"
						action="toggle-focus-blur"
						checked={settings.focusBlur}
						onChange={settings.toggleFocusBlur}
					/>
					<Row
						label="Fade the bars while typing"
						checked={settings.quietChrome}
						onChange={settings.toggleQuietChrome}
					/>
				</Group>

				<Group title="Checks">
					<Row
						label="Spelling and grammar"
						action="toggle-spellcheck"
						checked={settings.spellcheck}
						onChange={() => onRun("toggle-spellcheck")}
					/>
					<Row
						label="Style"
						checked={settings.lint}
						note={
							styleCheck
								? styleCheck.count === null
									? "Failed"
									: `${styleCheck.count} marked`
								: undefined
						}
						onChange={() => onRun("toggle-lint")}
					/>
					{settings.lint &&
						CHECKS.map((check) => (
							<Row
								key={check.id}
								inset
								label={check.label}
								checked={settings.lintCategories[check.id]}
								onChange={() => settings.toggleLintCategory(check.id)}
							/>
						))}
					{link("writing-check", "Writing check")}
				</Group>

				<Group title="Window">
					<Row
						label="Formatting toolbar"
						checked={settings.formattingToolbar}
						onChange={settings.toggleFormattingToolbar}
					/>
					<Row
						label="Status bar"
						action="toggle-status"
						checked={statusVisible}
						onChange={() => onRun("toggle-status")}
					/>
					<Row
						label="Tidy pasted text"
						checked={settings.smartPaste}
						onChange={settings.toggleSmartPaste}
					/>
					{canSplit && link("split-v", "Open side by side")}
					{link("toggle-email-preview", "Email preview")}
					{link("find-replace", "Find and replace")}
					{link("show-shortcuts", "Keyboard shortcuts")}
				</Group>
			</PopoverContent>
		</Popover>
	);
}
