"use client";

import { ChevronDown, X } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	NativeSelect,
	NativeSelectOption,
} from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { ALL_CATEGORIES } from "@/lib/lint/types";
import {
	dictionaryWord,
	dismissWithUndo,
	editIssue,
	fixAll,
	fixIssue,
} from "@/lib/proofing/actions";
import {
	type ActiveCheck,
	askForRewrite,
	hasFailed,
	openFirstIssue,
	openOneOf,
	useActiveCheck,
} from "@/lib/proofing/active-check";
import { restoreDismissed } from "@/lib/proofing/dismissed";
import { groupIssues, type IssueGroup } from "@/lib/proofing/groups";
import {
	AUDIENCE_LABELS,
	CATEGORY_HELP,
	CATEGORY_LABELS,
	fixLabel,
	gradeSummary,
	ruleLabel,
	summaryOf,
	VARIETY_LABELS,
} from "@/lib/proofing/labels";
import {
	CORRECTNESS_CATEGORIES,
	type DraftStats,
	ENGLISH_VARIETIES,
	type EngineState,
	type Issue,
	type IssueCategory,
	READING_AUDIENCES,
} from "@/lib/proofing/types";
import {
	normalizeLangTag,
	parseDocumentLanguage,
	resolveVariety,
	VARIETY_TAGS,
} from "@/lib/proofing/variety";
import { useStudioSettingsContext } from "@/lib/studio/settings-context";
import type { EnglishVarietySetting } from "@/lib/studio/settings-schema";

const CATEGORIES: IssueCategory[] = [
	...CORRECTNESS_CATEGORIES,
	...ALL_CATEGORIES,
];
const FIRST_ROWS = 5;
const MORE_ROWS = 25;

const quiet = "text-[var(--color-ink-tertiary)]";
const section =
	"flex flex-col gap-[var(--space-2)] border-t border-[var(--color-line)] pt-[var(--space-3)]";

type OnGoTo = (go: () => void) => void;

function engineNote(engine: EngineState, spellcheck: boolean): string | null {
	if (engine === "loading") return "Loading the checks. This happens once.";
	if (engine === "not-english")
		return "This draft does not look like English, so Recto left it alone. Your browser checks the spelling instead.";
	if (engine === "unavailable")
		return spellcheck
			? "Grammar checks could not load. Your browser checks the spelling for now."
			: "Some style checks could not load.";
	return null;
}

function Stats({ stats }: { stats: DraftStats }) {
	const hard = stats.hard + stats.veryHard;
	return (
		<section className={section} aria-label="Readability">
			<p className="flex items-baseline gap-2">
				<span className="text-[length:var(--text-h3)] font-medium tabular-nums text-[var(--color-ink-primary)]">
					{stats.grade === null ? "–" : `Grade ${stats.grade}`}
				</span>
				<span className={quiet}>{gradeSummary(stats)}</span>
			</p>
			{stats.sentences > 0 && (
				<p className="tabular-nums text-[var(--color-ink-secondary)]">
					{hard === 0
						? "No sentence is hard to read."
						: `${hard.toLocaleString()} of ${stats.sentences.toLocaleString()} ${stats.sentences === 1 ? "sentence" : "sentences"} ${hard === 1 ? "is" : "are"} hard to read.`}
				</p>
			)}
			<p className={`tabular-nums ${quiet}`}>
				{stats.paragraphs.toLocaleString()}{" "}
				{stats.paragraphs === 1 ? "paragraph" : "paragraphs"} ·{" "}
				{stats.characters.toLocaleString()} characters
			</p>
		</section>
	);
}

function GroupRow({
	group,
	check,
	openId,
	followsOpen,
	onGoTo,
	canRewrite,
}: {
	group: IssueGroup;
	check: ActiveCheck;
	openId: string | null;
	followsOpen: boolean;
	onGoTo: OnGoTo;
	canRewrite: boolean;
}) {
	const { issues, first, sharedFix } = group;
	const { addToDictionary } = useStudioSettingsContext();
	const rowRef = useRef<HTMLLIElement>(null);
	const at = issues.findIndex((issue) => issue.id === openId);
	const isOpen = at !== -1;
	const shouldScroll = isOpen && followsOpen;
	useEffect(() => {
		if (shouldScroll) rowRef.current?.scrollIntoView({ block: "nearest" });
	}, [shouldScroll]);

	const many = issues.length > 1;
	const word = dictionaryWord(first);
	const isHelped = CATEGORY_HELP[first.category] !== undefined;
	const leaveRow = () => {
		const row = rowRef.current;
		const neighbour = row?.nextElementSibling ?? row?.previousElementSibling;
		const target =
			neighbour?.querySelector("button") ??
			row
				?.closest("[data-check-panel]")
				?.querySelector<HTMLElement>("[role=status]");
		target?.focus({ preventScroll: true });
	};

	return (
		<li
			ref={rowRef}
			aria-current={isOpen || undefined}
			className="-mx-2 flex flex-col gap-[var(--space-1)] rounded-[var(--radius-sm)] p-2 aria-[current]:bg-[var(--color-accent-wash)]"
		>
			<button
				type="button"
				title="Show in the draft"
				onClick={() => onGoTo(() => openOneOf(issues))}
				className="flex min-h-6 flex-col justify-center gap-0.5 rounded-[var(--radius-sm)] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				<span className="flex items-baseline justify-between gap-2">
					<span className="line-clamp-2 min-w-0 break-words text-[var(--color-ink-primary)]">
						{first.text.trim() || CATEGORY_LABELS[first.category]}
					</span>
					{(many || first.severe) && (
						<span
							className={`shrink-0 tabular-nums ${isOpen ? "text-[var(--color-ink-secondary)]" : quiet}`}
						>
							{!many
								? "Very hard"
								: isOpen
									? `${at + 1} of ${issues.length}`
									: `${issues.length} times`}
						</span>
					)}
				</span>
				{!isHelped && (
					<span className="text-[var(--color-ink-secondary)]">
						{first.message}
					</span>
				)}
			</button>
			<div className="flex flex-wrap gap-[var(--space-1)]">
				{!many &&
					first.fixes.slice(0, 2).map((fix) => (
						<Button
							key={`${fix.from}:${fix.to}:${fix.text}`}
							size="xs"
							variant="outline"
							className="h-auto min-h-6 max-w-full whitespace-normal text-left"
							onClick={() => {
								leaveRow();
								fixIssue(first, fix);
							}}
						>
							{fixLabel(fix)}
						</Button>
					))}
				{canRewrite && !many && !word && first.fixes.length === 0 && (
					<Button
						size="xs"
						variant="outline"
						onClick={() => onGoTo(() => askForRewrite(first))}
					>
						Suggest a rewrite
					</Button>
				)}
				{!many && first.fixes.length === 0 && (
					<Button
						size="xs"
						variant="outline"
						onClick={() => onGoTo(() => editIssue(first, check.surface))}
					>
						Edit it
					</Button>
				)}
				{many && sharedFix && (
					<Button
						size="xs"
						variant="outline"
						className="h-auto min-h-6 max-w-full whitespace-normal text-left"
						onClick={() => {
							leaveRow();
							fixAll(issues);
						}}
					>
						{sharedFix.text.trim()
							? `Change all ${issues.length} to “${sharedFix.text.trim()}”`
							: `Fix all ${issues.length}`}
					</Button>
				)}
				{many && !sharedFix && (
					<Button
						size="xs"
						variant="outline"
						onClick={() => onGoTo(() => openOneOf(issues))}
					>
						{isOpen ? "Show the next one" : "Show them"}
					</Button>
				)}
				{word && (
					<Button
						size="xs"
						variant="ghost"
						onClick={() => {
							leaveRow();
							addToDictionary(word);
						}}
					>
						Add to dictionary
					</Button>
				)}
				<Button
					size="xs"
					variant="ghost"
					onClick={() => {
						leaveRow();
						dismissWithUndo(check.dismissalsKey, issues);
					}}
				>
					{many ? `Dismiss all ${issues.length}` : "Dismiss"}
				</Button>
			</div>
		</li>
	);
}

function CategorySection({
	category,
	issues,
	check,
	onGoTo,
	canRewrite,
}: {
	category: IssueCategory;
	issues: readonly Issue[];
	check: ActiveCheck;
	onGoTo: OnGoTo;
	canRewrite: boolean;
}) {
	const { open } = useActiveCheck();
	const id = useId();
	const [limit, setLimit] = useState(FIRST_ROWS);
	const groups = groupIssues(issues);
	const hidden = groups.length - limit;
	const help = CATEGORY_HELP[category];
	return (
		<section className={section} aria-labelledby={id}>
			<h2
				id={id}
				className="flex items-baseline gap-1.5 font-medium text-[var(--color-ink-primary)]"
			>
				<span
					aria-hidden
					className={`recto-check-dot recto-check--${category}`}
				/>
				{CATEGORY_LABELS[category]}
				<span className={`font-normal tabular-nums ${quiet}`}>
					{issues.length.toLocaleString()}
				</span>
			</h2>
			{help && <p className={quiet}>{help}</p>}
			<ul className="flex flex-col gap-[var(--space-1)]">
				{groups.slice(0, limit).map((group) => (
					<GroupRow
						key={group.key}
						group={group}
						check={check}
						openId={open?.id ?? null}
						followsOpen={open?.by !== "hover"}
						onGoTo={onGoTo}
						canRewrite={canRewrite}
					/>
				))}
			</ul>
			{hidden > 0 && (
				<Button
					size="sm"
					variant="ghost"
					className="self-start"
					onClick={() => setLimit(limit + MORE_ROWS)}
				>
					Show {Math.min(hidden, MORE_ROWS)} more
				</Button>
			)}
		</section>
	);
}

function RemovableList({
	title,
	entries,
	label,
	removeLabel,
	onRemove,
}: {
	title: string;
	entries: readonly string[];
	label: (entry: string) => string;
	removeLabel: (entry: string) => string;
	onRemove: (entry: string) => void;
}) {
	if (entries.length === 0) return null;
	return (
		<ul
			aria-label={title}
			className="flex max-h-40 flex-wrap gap-1 overflow-auto"
		>
			{entries.map((entry) => (
				<li key={entry}>
					<Button
						size="xs"
						variant="outline"
						onClick={() => onRemove(entry)}
						aria-label={removeLabel(label(entry))}
					>
						{label(entry)}
						<X aria-hidden />
					</Button>
				</li>
			))}
		</ul>
	);
}

function CheckSettings() {
	const settings = useStudioSettingsContext();
	const id = useId();
	const [isOpen, setIsOpen] = useState(false);
	const [word, setWord] = useState("");
	const addWord = (event: FormEvent) => {
		event.preventDefault();
		if (!word.trim()) return;
		settings.addToDictionary(word);
		setWord("");
	};

	return (
		<div className={section}>
			<Button
				variant="ghost"
				size="sm"
				aria-expanded={isOpen}
				aria-controls={`${id}-settings`}
				className="group/settings -mx-2 justify-between px-2 font-normal"
				onClick={() => setIsOpen(!isOpen)}
			>
				Check settings
				<ChevronDown
					aria-hidden
					className="transition-transform group-aria-expanded/settings:rotate-180 motion-reduce:transition-none"
				/>
			</Button>
			<div
				id={`${id}-settings`}
				hidden={!isOpen}
				className="flex flex-col gap-[var(--space-2)] [&[hidden]]:hidden"
			>
				<Label htmlFor={`${id}-audience`} className={quiet}>
					Written for
				</Label>
				<NativeSelect
					id={`${id}-audience`}
					size="sm"
					value={settings.readingAudience}
					onChange={(event) => {
						const audience = READING_AUDIENCES.find(
							(candidate) => candidate === event.target.value,
						);
						if (audience) settings.setReadingAudience(audience);
					}}
				>
					{READING_AUDIENCES.map((audience) => (
						<NativeSelectOption key={audience} value={audience}>
							{AUDIENCE_LABELS[audience]}
						</NativeSelectOption>
					))}
				</NativeSelect>

				<p className={quiet}>Style checks</p>
				{ALL_CATEGORIES.map((category) => (
					<div
						key={category}
						className="flex min-h-7 items-center justify-between"
					>
						<Label htmlFor={`${id}-${category}`}>
							{CATEGORY_LABELS[category]}
						</Label>
						<Switch
							id={`${id}-${category}`}
							size="sm"
							checked={settings.lintCategories[category]}
							onCheckedChange={() => settings.toggleLintCategory(category)}
						/>
					</div>
				))}

				<form onSubmit={addWord} className="flex flex-col gap-[var(--space-2)]">
					<Label htmlFor={`${id}-word`} className={quiet}>
						Your dictionary
					</Label>
					<div className="flex gap-1">
						<Input
							id={`${id}-word`}
							value={word}
							maxLength={64}
							placeholder="Add a word"
							spellCheck={false}
							autoComplete="off"
							className="h-7"
							onChange={(event) => setWord(event.target.value)}
						/>
						<Button type="submit" size="sm" variant="outline">
							Add
						</Button>
					</div>
				</form>
				<RemovableList
					title="Words in your dictionary"
					entries={settings.dictionary}
					label={(entry) => entry}
					removeLabel={(entry) => `Remove ${entry} from your dictionary`}
					onRemove={settings.removeFromDictionary}
				/>

				{settings.checksOff.length > 0 && (
					<p className={quiet}>Checks you turned off</p>
				)}
				<RemovableList
					title="Checks you turned off"
					entries={settings.checksOff}
					label={ruleLabel}
					removeLabel={(entry) => `Turn ${entry} back on`}
					onRemove={(rule) => settings.setCheckOff(rule, false)}
				/>
			</div>
		</div>
	);
}

export function CheckPanel({
	isPreview,
	isOpening = false,
	canRewrite,
	pieceLanguage = "",
	onPieceLanguageChange,
	onProofread,
	onGoTo,
}: {
	isPreview: boolean;
	isOpening?: boolean;
	canRewrite: boolean;
	pieceLanguage?: string;
	onPieceLanguageChange?: (lang: string) => void;
	onProofread?: () => void;
	onGoTo: OnGoTo;
}) {
	const settings = useStudioSettingsContext();
	const { check } = useActiveCheck();
	const id = useId();
	const statusRef = useRef<HTMLParagraphElement>(null);
	const parsedPieceLang = parseDocumentLanguage(pieceLanguage);
	const pieceSelectValue =
		parsedPieceLang === null
			? ""
			: parsedPieceLang === "other"
				? normalizeLangTag(pieceLanguage, pieceLanguage.trim())
				: VARIETY_TAGS[parsedPieceLang];
	const issues = check?.issues ?? [];
	const on = settings.spellcheck || settings.lint;
	const failed = hasFailed(check);
	const pieceLanguageDisabled = isPreview || isOpening;
	const pieceLanguageReason = isPreview
		? "Switch out of Preview to change this piece's language."
		: isOpening
			? "Opening this draft…"
			: null;
	const note = check?.stats
		? engineNote(check.engine, settings.spellcheck)
		: null;
	const summary = !on
		? "Find spelling mistakes, grammar slips and hard sentences, and fix them one by one. Your text stays on this device."
		: isPreview
			? "Preview is for reading. Switch to rich text, Markdown or Vim to check the draft."
			: failed
				? check?.retry
					? "The writing check failed."
					: "The writing check failed. Edit the draft to try again."
				: !check?.stats
					? "Checking…"
					: issues.length === 0
						? check.engine === "ready"
							? "Nothing to fix."
							: ""
						: summaryOf(issues);
	const checkDraft = () => {
		settings.toggleSpellcheck();
		settings.toggleLint();
		statusRef.current?.focus();
	};

	return (
		<div
			data-check-panel
			className="flex flex-col gap-[var(--space-3)] p-[var(--space-4)] text-[length:var(--text-ui-sm)]"
		>
			<div className="flex items-center justify-between">
				<Label htmlFor={`${id}-correctness`}>Spelling and grammar</Label>
				<Switch
					id={`${id}-correctness`}
					checked={settings.spellcheck}
					onCheckedChange={settings.toggleSpellcheck}
				/>
			</div>
			<div className="flex items-center justify-between">
				<Label htmlFor={`${id}-style`}>Style</Label>
				<Switch
					id={`${id}-style`}
					checked={settings.lint}
					onCheckedChange={settings.toggleLint}
				/>
			</div>
			<div className={section}>
				{onPieceLanguageChange && (
					<div className="flex flex-col gap-[var(--space-1)]">
						<Label htmlFor={`${id}-piece-language`} className={quiet}>
							This piece
						</Label>
						<NativeSelect
							id={`${id}-piece-language`}
							size="sm"
							disabled={pieceLanguageDisabled}
							aria-describedby={
								pieceLanguageReason ? `${id}-piece-language-note` : undefined
							}
							value={pieceSelectValue}
							onChange={(event) => onPieceLanguageChange(event.target.value)}
						>
							<NativeSelectOption value="">
								Default (
								{VARIETY_LABELS[resolveVariety(settings.englishVariety)]})
							</NativeSelectOption>
							{ENGLISH_VARIETIES.map((variety) => (
								<NativeSelectOption key={variety} value={VARIETY_TAGS[variety]}>
									{VARIETY_LABELS[variety]} English
								</NativeSelectOption>
							))}
							{parsedPieceLang === "other" && pieceSelectValue && (
								<NativeSelectOption value={pieceSelectValue}>
									Other ({pieceSelectValue})
								</NativeSelectOption>
							)}
						</NativeSelect>
						{pieceLanguageReason && (
							<p id={`${id}-piece-language-note`} className={quiet}>
								{pieceLanguageReason}
							</p>
						)}
					</div>
				)}
				<div className="flex flex-col gap-[var(--space-1)]">
					<Label htmlFor={`${id}-default-language`} className={quiet}>
						Default language
					</Label>
					<NativeSelect
						id={`${id}-default-language`}
						size="sm"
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
			</div>
			{note && <p className={quiet}>{note}</p>}
			<div className={section}>
				<p
					ref={statusRef}
					role="status"
					tabIndex={-1}
					className={`outline-none ${issues.length > 0 ? "font-medium text-[var(--color-ink-primary)]" : "text-[var(--color-ink-secondary)]"}`}
				>
					{summary}
				</p>
				{!on && !isPreview && (
					<Button size="sm" className="self-start" onClick={checkDraft}>
						Check this draft
					</Button>
				)}
				{on && !isPreview && failed && check?.retry && (
					<Button
						size="sm"
						variant="outline"
						className="self-start"
						onClick={() => {
							check.retry?.();
							statusRef.current?.focus();
						}}
					>
						Try again
					</Button>
				)}
				{issues.length > 0 && (
					<>
						<Button
							size="sm"
							className="self-start"
							onClick={() => onGoTo(openFirstIssue)}
						>
							Fix them one by one
						</Button>
						<p className={`pointer-coarse:hidden ${quiet}`}>
							Or point at a mark in the draft to see what to change.
						</p>
					</>
				)}
			</div>
			{check &&
				CATEGORIES.map((category) => {
					const found = issues.filter((issue) => issue.category === category);
					return (
						found.length > 0 && (
							<CategorySection
								key={category}
								category={category}
								issues={found}
								check={check}
								onGoTo={onGoTo}
								canRewrite={canRewrite}
							/>
						)
					);
				})}
			{check && check.dismissed > 0 && (
				<p className={`flex items-center justify-between ${quiet}`}>
					{check.dismissed.toLocaleString()} dismissed
					<Button
						size="xs"
						variant="ghost"
						onClick={() => {
							if (check.dismissalsKey) restoreDismissed(check.dismissalsKey);
							statusRef.current?.focus();
						}}
					>
						Show again
					</Button>
				</p>
			)}
			{on && check?.stats && <Stats stats={check.stats} />}
			{on && onProofread && !isPreview && (
				<div className={section}>
					<p className={quiet}>
						Some errors depend on the meaning. Assist can read for those.
					</p>
					<Button
						size="sm"
						variant="outline"
						className="self-start"
						onClick={onProofread}
					>
						Proofread with Assist
					</Button>
				</div>
			)}
			{on && <CheckSettings />}
		</div>
	);
}
