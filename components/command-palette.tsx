"use client";

import { Command } from "cmdk";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { Id } from "@/convex/_generated/dataModel";
import {
	ACTIONS,
	type ActionId,
	type ActionState,
	actionLabel,
	shortcutHint,
} from "@/lib/keyboard/actions";
import { rankMatches, type Searchable } from "@/lib/keyboard/palette-search";

type PaletteDocument = {
	_id: Id<"documents">;
	title: string;
	updatedAt: number;
};

type PaletteHeading = { text: string; depth: number; index: number };

type Item = Searchable & {
	key: string;
	hint: string;
	indent?: number;
	run: () => void;
};

type CommandPaletteProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	scope: "all" | "headings";
	initialQuery: string;
	documents: PaletteDocument[] | undefined;
	headings: PaletteHeading[];
	state: ActionState;
	isAvailable: (id: ActionId) => boolean;
	onRunAction: (id: ActionId) => void;
	onOpenDocument: (id: Id<"documents">) => void;
	onJumpToHeading: (index: number) => void;
};

const STARTERS: ActionId[] = [
	"new-document",
	"go-to-heading",
	"toggle-notes",
	"toggle-comments",
	"version-history",
	"manage-sharing",
	"toggle-focus",
	"show-shortcuts",
];

const RECENT_COUNT = 5;

const ITEM =
	"recto-item flex min-h-9 cursor-pointer items-center gap-[var(--space-3)] px-[var(--space-3)] py-[var(--space-1)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-primary)]";

const GROUP =
	"[&_[cmdk-group-heading]]:px-[var(--space-3)] [&_[cmdk-group-heading]]:pt-[var(--space-3)] [&_[cmdk-group-heading]]:pb-[var(--space-1)] [&_[cmdk-group-heading]]:text-[length:var(--text-ui-sm)] [&_[cmdk-group-heading]]:text-[var(--color-ink-tertiary)]";

export function CommandPalette(props: CommandPaletteProps) {
	const { open, onOpenChange, scope, initialQuery } = props;
	const inputRef = useRef<HTMLInputElement>(null);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				aria-label="Command palette"
				showCloseButton={false}
				initialFocus={inputRef}
				className="recto-panel top-[min(18vh,7rem)] block translate-y-0 overflow-hidden p-0 ring-0 sm:max-w-lg"
			>
				<PaletteBody
					key={`${scope}:${initialQuery}`}
					{...props}
					inputRef={inputRef}
				/>
			</DialogContent>
		</Dialog>
	);
}

function PaletteBody({
	onOpenChange,
	scope,
	initialQuery,
	documents,
	headings,
	state,
	isAvailable,
	onRunAction,
	onOpenDocument,
	onJumpToHeading,
	inputRef,
}: CommandPaletteProps & { inputRef: RefObject<HTMLInputElement | null> }) {
	const [query, setQuery] = useState(initialQuery);
	const [selected, setSelected] = useState("");
	const listRef = useRef<HTMLDivElement>(null);

	const commands = useMemo(
		() =>
			ACTIONS.filter(
				(def) => def.inPalette !== false && isAvailable(def.id),
			).map(
				(def): Item => ({
					key: def.id,
					kind: "command",
					label: actionLabel(def, state),
					aliases: [def.label, ...(def.aliases ?? [])],
					section: def.section,
					hint: shortcutHint(def),
					run: () => onRunAction(def.id),
				}),
			),
		[isAvailable, state, onRunAction],
	);
	const documentItems = useMemo(
		() =>
			(documents ?? []).map(
				(doc): Item => ({
					key: doc._id,
					kind: "document",
					label: doc.title,
					hint: "Document",
					run: () => onOpenDocument(doc._id),
				}),
			),
		[documents, onOpenDocument],
	);
	const headingItems = useMemo(
		() =>
			headings.map(
				(heading): Item => ({
					key: `heading-${heading.index}`,
					kind: "heading",
					label: heading.text || "(untitled heading)",
					hint: `H${heading.depth}`,
					indent: heading.depth - 1,
					run: () => onJumpToHeading(heading.index),
				}),
			),
		[headings, onJumpToHeading],
	);

	const searching = query.trim() !== "";
	const groups = useMemo((): { title: string; items: Item[] }[] => {
		if (scope === "headings") {
			return [
				{
					title: "Headings",
					items: searching ? rankMatches(query, headingItems) : headingItems,
				},
			];
		}
		if (searching) {
			return [
				{
					title: "Results",
					items: rankMatches(query, [...commands, ...documentItems]),
				},
			];
		}
		return [
			{
				title: "Recent documents",
				items: documentItems.slice(0, RECENT_COUNT),
			},
			{
				title: "Commands",
				items: STARTERS.flatMap(
					(id) => commands.find((item) => item.key === id) ?? [],
				),
			},
		];
	}, [scope, searching, query, headingItems, commands, documentItems]);

	const visible = groups.filter(({ items }) => items.length > 0);
	const unavailable = useMemo(
		() =>
			rankMatches(
				query,
				ACTIONS.filter(
					(def) => def.inPalette !== false && !isAvailable(def.id),
				).map((def) => ({
					kind: "command" as const,
					label: actionLabel(def, state),
					aliases: [def.label, ...(def.aliases ?? [])],
					section: def.section,
				})),
			)[0],
		[query, isAvailable, state],
	);
	const first = visible[0]?.items[0]?.key ?? "";
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new query puts the selection back on the best match
	useEffect(() => {
		setSelected(first);
		listRef.current?.scrollTo({ top: 0 });
	}, [first, query]);

	return (
		<Command
			label="Command palette"
			shouldFilter={false}
			value={selected}
			onValueChange={setSelected}
			loop
		>
			<div className="border-b border-[var(--color-line)] px-[var(--space-4)]">
				<Command.Input
					ref={inputRef}
					value={query}
					onValueChange={setQuery}
					placeholder={
						scope === "headings"
							? "Go to heading…"
							: "Search commands and documents…"
					}
					className="h-12 w-full bg-transparent text-[length:var(--text-ui)] text-[var(--color-ink-primary)] outline-none placeholder:text-[var(--color-ink-tertiary)]"
				/>
			</div>
			{visible.length === 0 && (
				<p
					role="status"
					className="px-[var(--space-4)] py-[var(--space-5)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]"
				>
					{scope === "headings" && !searching
						? "This document has no headings yet."
						: scope === "all" && unavailable
							? `"${unavailable.label.replace("…", "")}" is not available right now.`
							: `Nothing matches "${query.trim()}".`}
				</p>
			)}
			<Command.List
				ref={listRef}
				className={
					visible.length === 0
						? "hidden"
						: "max-h-[24rem] overflow-y-auto p-[var(--space-1)]"
				}
			>
				{visible.map(({ title, items }) => (
					<Command.Group key={title} heading={title} className={GROUP}>
						{items.map((item) => (
							<Command.Item
								key={item.key}
								value={item.key}
								onSelect={() => {
									item.run();
									onOpenChange(false);
								}}
								className={ITEM}
							>
								<span
									className="min-w-0 flex-1 truncate"
									style={
										item.indent
											? { paddingInlineStart: `${item.indent * 12}px` }
											: undefined
									}
								>
									{item.label}
								</span>
								{item.hint &&
									(item.kind === "command" ? (
										<kbd className="recto-kbd">{item.hint}</kbd>
									) : (
										<span className="shrink-0 text-[var(--color-ink-secondary)]">
											{item.hint}
										</span>
									))}
							</Command.Item>
						))}
					</Command.Group>
				))}
			</Command.List>
		</Command>
	);
}
