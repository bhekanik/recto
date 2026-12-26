"use client";

import { X } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import {
	applyFixOrExplain,
	dictionaryWord,
	editIssue,
} from "@/components/proofing/issue-card";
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
	hasFailed,
	openIssue,
	openNextIssue,
	useActiveCheck,
} from "@/lib/proofing/active-check";
import {
	dismissIssue,
	restoreDismissed,
	useDismissed,
} from "@/lib/proofing/dismissed";
import {
	AUDIENCE_LABELS,
	CATEGORY_LABELS,
	fixLabel,
	gradeSummary,
	ruleLabel,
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
import { resolveVariety } from "@/lib/proofing/variety";
import { useStudioSettingsContext } from "@/lib/studio/settings-context";
import type { EnglishVarietySetting } from "@/lib/studio/settings-schema";

const CATEGORIES: IssueCategory[] = [
	...CORRECTNESS_CATEGORIES,
	...ALL_CATEGORIES,
];
const PAGE = 60;

const quiet = "text-[var(--color-ink-tertiary)]";
const section =
	"flex flex-col gap-[var(--space-2)] border-t border-[var(--color-line)] pt-[var(--space-3)]";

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
	const numbers: [string, number][] = [
		["Words", stats.words],
		["Sentences", stats.sentences],
		["Paragraphs", stats.paragraphs],
		["Characters", stats.characters],
		["Hard sentences", stats.hard],
		["Very hard", stats.veryHard],
	];
	return (
		<section className={section} aria-label="Readability">
			<p className="flex items-baseline gap-2">
				<span className="text-[length:var(--text-h3)] font-medium tabular-nums text-[var(--color-ink-primary)]">
					{stats.grade === null ? "–" : `Grade ${stats.grade}`}
				</span>
				<span className={quiet}>{gradeSummary(stats)}</span>
			</p>
			<dl className="grid grid-cols-2 gap-x-[var(--space-4)] gap-y-1">
				{numbers.map(([label, value]) => (
					<div key={label} className="flex justify-between gap-2">
						<dt className={quiet}>{label}</dt>
						<dd className="tabular-nums text-[var(--color-ink-secondary)]">
							{value.toLocaleString()}
						</dd>
					</div>
				))}
			</dl>
		</section>
	);
}

function IssueRow({
	issue,
	documentId,
	onGoTo,
	onRewrite,
}: {
	issue: Issue;
	documentId: string;
	onGoTo: (go: () => void) => void;
	onRewrite?: (issue: Issue) => void;
}) {
	const { check, open } = useActiveCheck();
	const isOpen = open?.id === issue.id;
	const rowRef = useRef<HTMLLIElement>(null);
	const shouldScroll = isOpen && open.by !== "hover";
	useEffect(() => {
		if (shouldScroll) rowRef.current?.scrollIntoView({ block: "nearest" });
	}, [shouldScroll]);
	const { addToDictionary } = useStudioSettingsContext();
	const word = dictionaryWord(issue);
	return (
		<li
			ref={rowRef}
			aria-current={isOpen || undefined}
			className="-mx-2 flex flex-col gap-[var(--space-1)] rounded-[var(--radius-sm)] p-2 aria-[current]:bg-[var(--color-accent-wash)]"
		>
			<button
				type="button"
				onClick={() =>
					onGoTo(() => {
						if (check?.surface?.reveal(issue.id))
							openIssue(issue.id, "keyboard");
					})
				}
				className="flex flex-col gap-0.5 rounded-[var(--radius-sm)] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				<span className="flex items-baseline gap-1.5">
					<span
						aria-hidden
						className={`recto-check-dot recto-check--${issue.category} translate-y-[-1px]`}
					/>
					<span className="line-clamp-2 min-w-0 break-words font-medium text-[var(--color-ink-primary)]">
						{issue.text.trim() || CATEGORY_LABELS[issue.category]}
					</span>
				</span>
				<span className="text-[var(--color-ink-secondary)]">
					{issue.message}
				</span>
			</button>
			<div className="flex flex-wrap gap-[var(--space-1)]">
				{issue.fixes.slice(0, 2).map((fix) => (
					<Button
						key={`${fix.from}:${fix.to}:${fix.text}`}
						size="xs"
						variant="outline"
						className="h-auto min-h-6 max-w-full whitespace-normal text-left"
						onClick={() => applyFixOrExplain(issue, fix)}
					>
						{fixLabel(fix)}
					</Button>
				))}
				{issue.fixes.length === 0 && (
					<Button
						size="xs"
						variant="outline"
						onClick={() =>
							onGoTo(() => editIssue(issue, check?.surface ?? null))
						}
					>
						Edit it
					</Button>
				)}
				{word && (
					<Button
						size="xs"
						variant="ghost"
						onClick={() => addToDictionary(word)}
					>
						Add to dictionary
					</Button>
				)}
				{onRewrite && issue.category === "readability" && (
					<Button size="xs" variant="ghost" onClick={() => onRewrite(issue)}>
						Suggest rewrites
					</Button>
				)}
				<Button
					size="xs"
					variant="ghost"
					onClick={() => dismissIssue(documentId, issue.key)}
				>
					Dismiss
				</Button>
			</div>
		</li>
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

function Options({ documentId }: { documentId: string | null }) {
	const settings = useStudioSettingsContext();
	const dismissed = useDismissed(documentId);
	const id = useId();
	const [word, setWord] = useState("");
	const addWord = (event: FormEvent) => {
		event.preventDefault();
		if (!word.trim()) return;
		settings.addToDictionary(word);
		setWord("");
	};

	return (
		<section className={section} aria-label="Options">
			<Label htmlFor={`${id}-variety`} className={quiet}>
				English
			</Label>
			<NativeSelect
				id={`${id}-variety`}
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
						{VARIETY_LABELS[variety]}
					</NativeSelectOption>
				))}
			</NativeSelect>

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
				<div key={category} className="flex items-center justify-between">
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

			{documentId && dismissed.length > 0 && (
				<Button
					size="sm"
					variant="outline"
					className="self-start"
					onClick={() => restoreDismissed(documentId)}
				>
					Restore {dismissed.length} dismissed
				</Button>
			)}
		</section>
	);
}

export function CheckPanel({
	documentId,
	isPreview,
	onRewrite,
	onProofread,
	onGoTo,
}: {
	documentId: string | null;
	isPreview: boolean;
	onRewrite?: (issue: Issue) => void;
	onProofread?: () => void;
	onGoTo: (go: () => void) => void;
}) {
	const settings = useStudioSettingsContext();
	const { check } = useActiveCheck();
	const id = useId();
	const [filter, setFilter] = useState<IssueCategory | null>(null);
	const [limit, setLimit] = useState(PAGE);
	const issues = check?.issues ?? [];
	const counts = new Map<IssueCategory, number>();
	for (const issue of issues)
		counts.set(issue.category, (counts.get(issue.category) ?? 0) + 1);
	const activeFilter = filter && counts.has(filter) ? filter : null;
	const shown = activeFilter
		? issues.filter((issue) => issue.category === activeFilter)
		: issues;
	const on = settings.spellcheck || settings.lint;
	const note = check ? engineNote(check.engine, settings.spellcheck) : null;
	const summary = !on
		? "Turn on a check to begin."
		: isPreview
			? "Preview is for reading. Switch to rich text, Markdown or Vim to check the draft."
			: hasFailed(check)
				? "The writing check failed. Edit the draft to try again."
				: !check?.stats
					? "Checking…"
					: issues.length === 0
						? check.engine === "ready"
							? "Nothing to fix."
							: ""
						: `${issues.length.toLocaleString()} ${issues.length === 1 ? "suggestion" : "suggestions"}`;

	return (
		<div className="flex flex-col gap-[var(--space-3)] p-[var(--space-4)] text-[length:var(--text-ui-sm)]">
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
			{note && <p className={quiet}>{note}</p>}
			<section className={section} aria-label="Suggestions">
				<p role="status" className="text-[var(--color-ink-secondary)]">
					{summary}
				</p>
				{issues.length > 0 && (
					<>
						<p className={quiet}>
							Point at a marked word in the draft to see what to change, or work
							through the list.
						</p>
						<Button
							size="sm"
							className="self-start"
							onClick={() => onGoTo(() => openNextIssue())}
						>
							Fix them one by one
						</Button>
					</>
				)}
				{counts.size > 1 && (
					<div className="flex flex-wrap gap-1">
						{CATEGORIES.filter((category) => counts.has(category)).map(
							(category) => (
								<Button
									key={category}
									size="xs"
									variant={activeFilter === category ? "secondary" : "ghost"}
									aria-pressed={activeFilter === category}
									onClick={() => {
										setLimit(PAGE);
										setFilter(activeFilter === category ? null : category);
									}}
								>
									<span
										aria-hidden
										className={`recto-check-dot recto-check--${category}`}
									/>
									{CATEGORY_LABELS[category]}
									<span className="tabular-nums">{counts.get(category)}</span>
								</Button>
							),
						)}
					</div>
				)}
				{check && shown.length > 0 && (
					<ul className="flex flex-col gap-[var(--space-1)]">
						{shown.slice(0, limit).map((issue) => (
							<IssueRow
								key={issue.id}
								issue={issue}
								documentId={check.documentId}
								onGoTo={onGoTo}
								onRewrite={onRewrite}
							/>
						))}
					</ul>
				)}
				{shown.length > limit && (
					<Button
						size="sm"
						variant="outline"
						onClick={() => setLimit(limit + PAGE)}
					>
						Show more
					</Button>
				)}
				{onProofread && !isPreview && (
					<Button
						size="sm"
						variant="outline"
						className="self-start"
						onClick={onProofread}
					>
						Proofread with Assist
					</Button>
				)}
			</section>
			{on && check?.stats && <Stats stats={check.stats} />}
			<Options documentId={documentId} />
		</div>
	);
}
