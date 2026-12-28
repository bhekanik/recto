"use client";

import { Minus, Plus } from "lucide-react";
import { useId } from "react";

import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
	NativeSelect,
	NativeSelectOption,
} from "@/components/ui/native-select";
import { PopoverContent } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ACTIONS, type ActionId, shortcutHint } from "@/lib/keyboard/actions";
import { VARIETY_LABELS } from "@/lib/proofing/labels";
import { ENGLISH_VARIETIES } from "@/lib/proofing/types";
import { resolveVariety } from "@/lib/proofing/variety";
import type { EnglishVarietySetting } from "@/lib/studio/settings-schema";
import {
	APPEARANCES,
	READING_SCALE_MAX,
	READING_SCALE_MIN,
	type StudioSettingsApi,
	THEMES,
} from "@/lib/studio/use-studio-settings";

export type ViewMenuState = {
	settings: StudioSettingsApi;
	darkPalettes: boolean;
	statusVisible: boolean;
	zen: boolean;
	canSplit: boolean;
	onRun: (id: ActionId) => void;
};

function hint(id: ActionId): string {
	const def = ACTIONS.find((action) => action.id === id);
	return def ? shortcutHint(def) : "";
}

function Row({
	label,
	action,
	checked,
	onChange,
}: {
	label: string;
	action?: ActionId;
	checked: boolean;
	onChange: () => void;
}) {
	const id = useId();
	const chord = action ? hint(action) : "";
	return (
		<div className="flex min-h-7 items-center gap-[var(--space-2)]">
			<span id={id} className="flex-1 text-[var(--color-ink-primary)]">
				{label}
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
		<section className="flex flex-col gap-[var(--space-1)] border-t border-[var(--color-line)] pt-[var(--space-2)] first:border-t-0 first:pt-0">
			<h2 className="mb-[var(--space-1)] text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-tertiary)]">
				{title}
			</h2>
			{children}
		</section>
	);
}

export function ViewMenuContent({
	settings,
	darkPalettes,
	statusVisible,
	zen,
	canSplit,
	onRun,
	onClose,
}: ViewMenuState & { onClose: () => void }) {
	const defaultLanguageId = useId();
	const pct = Math.round(settings.readingScale * 100);
	const atMin = settings.readingScale <= READING_SCALE_MIN;
	const atMax = settings.readingScale >= READING_SCALE_MAX;
	const leave = (id: ActionId) => {
		onClose();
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
		<PopoverContent
			align="end"
			aria-label="View options"
			className="max-h-[calc(100dvh-4rem)] w-80 max-w-[calc(100vw-1rem)] gap-[var(--space-2)] overflow-y-auto border border-[var(--color-line)] bg-[var(--color-bg-raised)] p-[var(--space-3)] text-[length:var(--text-ui-sm)]"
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
						title={atMin ? "Minimum text size" : "Decrease text size"}
						disabled={atMin}
						onClick={settings.zoomOut}
					>
						<Minus aria-hidden />
					</Button>
					<Button
						variant="ghost"
						size="sm"
						aria-label={`${pct}%, reset text size`}
						title="Reset text size"
						className="min-w-12 font-normal tabular-nums"
						onClick={settings.zoomReset}
					>
						{pct}%
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Increase text size"
						title={atMax ? "Maximum text size" : "Increase text size"}
						disabled={atMax}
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
					onChange={() => onRun("toggle-lint")}
				/>
				<div className="flex min-h-7 items-center justify-between gap-[var(--space-2)] pt-[var(--space-1)]">
					<Label
						htmlFor={defaultLanguageId}
						className="shrink-0 whitespace-nowrap font-normal text-[var(--color-ink-primary)]"
					>
						Default language
					</Label>
					<NativeSelect
						id={defaultLanguageId}
						size="sm"
						className="min-w-0 max-w-44"
						value={settings.englishVariety}
						onChange={(event) =>
							settings.setEnglishVariety(
								event.target.value as EnglishVarietySetting,
							)
						}
					>
						<NativeSelectOption value="auto">
							Match browser ({VARIETY_LABELS[resolveVariety("auto")]})
						</NativeSelectOption>
						{ENGLISH_VARIETIES.map((variety) => (
							<NativeSelectOption key={variety} value={variety}>
								{VARIETY_LABELS[variety]} English
							</NativeSelectOption>
						))}
					</NativeSelect>
				</div>
				{link("writing-check", "Writing check")}
			</Group>

			<Group title="Window">
				<div className="hidden lg:block">
					<Row
						label="Compact status bar"
						checked={settings.compactStatusBar}
						onChange={settings.toggleCompactStatusBar}
					/>
				</div>
				<Row
					label="Page sheet"
					checked={settings.showsSheet}
					onChange={settings.toggleSheet}
				/>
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
	);
}
