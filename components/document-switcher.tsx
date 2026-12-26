"use client";

import { Command } from "cmdk";
import { Columns2, FilePlus, Pencil, Share, Trash2 } from "lucide-react";
import {
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { QueryFailed } from "@/components/query-failed";
import { ShareDialog } from "@/components/share-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { dispatchFocusEditor } from "@/lib/keyboard/app-shortcuts";
import { rankMatches, type Searchable } from "@/lib/keyboard/palette-search";
import { useLiveQuery } from "@/lib/live-query/use-live-query";
import type { useDocumentActions } from "@/lib/studio/use-document-actions";
import { useWorkspace } from "@/lib/workspace/workspace-context";

type DocumentSwitcherProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	canSplit: boolean;
	documentActions: ReturnType<typeof useDocumentActions>;
};

type Row = Searchable & {
	id: Id<"documents">;
	owned: boolean;
	detail: string;
};

const ITEM =
	"recto-item flex min-h-9 cursor-pointer items-center gap-[var(--space-3)] px-[var(--space-3)] py-[var(--space-1)] text-[length:var(--text-ui-sm)]";

const GROUP =
	"[&_[cmdk-group-heading]]:px-[var(--space-3)] [&_[cmdk-group-heading]]:pt-[var(--space-2)] [&_[cmdk-group-heading]]:pb-[var(--space-1)] [&_[cmdk-group-heading]]:text-[length:var(--text-ui-sm)] [&_[cmdk-group-heading]]:text-[var(--color-ink-tertiary)]";

function words(count: number): string {
	return `${count.toLocaleString()} ${count === 1 ? "word" : "words"}`;
}

export function DocumentSwitcher({
	open,
	onOpenChange,
	canSplit,
	documentActions,
}: DocumentSwitcherProps) {
	const [shareTarget, setShareTarget] = useState<Row | null>(null);
	const pickedRef = useRef(false);
	const inputRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (open) pickedRef.current = false;
	}, [open]);
	return (
		<>
			<Dialog open={open} onOpenChange={onOpenChange}>
				<DialogContent
					aria-label="Document switcher"
					showCloseButton={false}
					initialFocus={inputRef}
					finalFocus={() => !pickedRef.current}
					className="recto-panel top-[min(18vh,7rem)] block translate-y-0 overflow-hidden p-0 ring-0 sm:max-w-lg"
				>
					<SwitcherBody
						inputRef={inputRef}
						canSplit={canSplit}
						documentActions={documentActions}
						onLeave={(picked) => {
							pickedRef.current = true;
							onOpenChange(false);
							if (picked) dispatchFocusEditor();
						}}
						onReturn={() => onOpenChange(true)}
						onShare={setShareTarget}
					/>
				</DialogContent>
			</Dialog>
			<ShareDialog
				documentId={shareTarget?.id ?? null}
				title={shareTarget?.label ?? ""}
				open={shareTarget !== null}
				onOpenChange={(next) => {
					if (!next) setShareTarget(null);
				}}
			/>
		</>
	);
}

function SwitcherBody({
	inputRef,
	canSplit,
	documentActions,
	onLeave,
	onReturn,
	onShare,
}: {
	inputRef: RefObject<HTMLInputElement | null>;
	canSplit: boolean;
	documentActions: DocumentSwitcherProps["documentActions"];
	onLeave: (picked: boolean) => void;
	onReturn: () => void;
	onShare: (row: Row) => void;
}) {
	const { workspace, actions } = useWorkspace();
	const ownList = useLiveQuery(api.documents.list, {});
	const sharedList = useLiveQuery(api.review.listSharedWithMe, {});
	const { data: documents } = ownList;
	const { data: sharedWithMe } = sharedList;
	const unreadLists = [ownList, sharedList].filter(
		({ data, error }) => !data?.length && error,
	);
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState("");
	const frameRef = useRef<HTMLDivElement>(null);
	const [toolsTop, setToolsTop] = useState<number | null>(null);

	const rows = useMemo(() => {
		const owned = (documents ?? []).map(
			(doc): Row => ({
				id: doc._id,
				label: doc.title,
				kind: "document",
				owned: true,
				detail: words(doc.wordCount),
			}),
		);
		const shared = (sharedWithMe ?? []).map(
			(doc): Row => ({
				id: doc._id,
				label: doc.title,
				kind: "document",
				owned: false,
				detail: doc.role === "suggester" ? "Can suggest" : "Can comment",
			}),
		);
		const match = (list: Row[]) =>
			query.trim() ? rankMatches(query, list, 200) : list;
		return { owned: match(owned), shared: match(shared) };
	}, [documents, sharedWithMe, query]);

	const all = [...rows.owned, ...rows.shared];
	const row = all.find(({ id }) => id === selected) ?? null;
	const first = all[0]?.id ?? "";
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new query puts the selection back on the best match
	useEffect(() => setSelected(first), [first, query]);

	const placeTools = useCallback(() => {
		const frame = frameRef.current;
		const item = frame?.querySelector('[cmdk-item][data-selected="true"]');
		if (!frame || !item) {
			setToolsTop(null);
			return;
		}
		const frameBox = frame.getBoundingClientRect();
		const box = item.getBoundingClientRect();
		const inView =
			box.top >= frameBox.top - 1 && box.bottom <= frameBox.bottom + 1;
		setToolsTop(inView ? box.top - frameBox.top : null);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the selected row and the list decide where the buttons sit
	useLayoutEffect(() => {
		placeTools();
		const frame = requestAnimationFrame(placeTools);
		return () => cancelAnimationFrame(frame);
	}, [placeTools, selected, rows]);

	const show = (documentId: Id<"documents">) => {
		if (workspace) actions.setPaneDocument(workspace.activePaneId, documentId);
		onLeave(true);
	};
	const showBeside = (documentId: Id<"documents">) => {
		const result = actions.splitActivePane("horizontal");
		if (result) actions.setPaneDocument(result.newPaneId, documentId);
		onLeave(true);
	};
	const ask = async (question: () => Promise<void>) => {
		onLeave(false);
		await question();
		onReturn();
	};

	const item = (entry: Row) => (
		<Command.Item
			key={entry.id}
			value={entry.id}
			onSelect={() => show(entry.id)}
			className={ITEM}
		>
			<span className="min-w-0 flex-1 truncate text-[var(--color-ink-primary)]">
				{entry.label}
			</span>
			<span
				className={`shrink-0 tabular-nums text-[var(--color-ink-secondary)] ${entry.id === selected && toolsTop !== null ? "invisible min-w-28" : ""}`}
			>
				{entry.detail}
			</span>
		</Command.Item>
	);

	return (
		<Command
			label="Documents"
			shouldFilter={false}
			value={selected}
			onValueChange={setSelected}
			loop
			onKeyDown={(event) => {
				if (event.key === "Enter" && event.shiftKey && row && canSplit) {
					event.preventDefault();
					showBeside(row.id);
				}
			}}
		>
			<div className="border-b border-[var(--color-line)] px-[var(--space-4)]">
				<Command.Input
					ref={inputRef}
					value={query}
					onValueChange={setQuery}
					placeholder="Search documents…"
					className="h-12 w-full bg-transparent text-[length:var(--text-ui)] text-[var(--color-ink-primary)] outline-none placeholder:text-[var(--color-ink-tertiary)]"
				/>
			</div>
			{unreadLists.length > 0 && (
				<div className="p-[var(--space-2)]">
					<QueryFailed
						onRetry={() => {
							for (const list of unreadLists) list.retry();
						}}
					>
						{unreadLists.includes(ownList)
							? "Your documents did not load."
							: "The documents shared with you did not load."}
					</QueryFailed>
				</div>
			)}
			{documents && unreadLists.length === 0 && all.length === 0 && (
				<p
					role="status"
					className="px-[var(--space-4)] py-[var(--space-5)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]"
				>
					{query.trim()
						? `No document matches "${query.trim()}".`
						: "No documents yet."}
				</p>
			)}
			<div ref={frameRef} className="relative overflow-hidden">
				<Command.List
					onScroll={placeTools}
					className={
						all.length === 0
							? "hidden"
							: "max-h-[22rem] overflow-y-auto p-[var(--space-1)]"
					}
				>
					{rows.owned.length > 0 && (
						<Command.Group heading="Your documents" className={GROUP}>
							{rows.owned.map(item)}
						</Command.Group>
					)}
					{rows.shared.length > 0 && (
						<Command.Group heading="Shared with you" className={GROUP}>
							{rows.shared.map(item)}
						</Command.Group>
					)}
				</Command.List>
				{row && toolsTop !== null && (
					<div
						role="toolbar"
						aria-label={`Actions for ${row.label}`}
						className="absolute right-[var(--space-3)] flex h-9 items-center"
						style={{ top: toolsTop }}
						onKeyDown={(event) => {
							if (event.key === "Enter") event.stopPropagation();
						}}
					>
						{canSplit && (
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={`Open ${row.label} side by side`}
								title="Open side by side"
								onClick={() => showBeside(row.id)}
							>
								<Columns2 aria-hidden />
							</Button>
						)}
						{row.owned && (
							<>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={`Rename ${row.label}`}
									title="Rename"
									onClick={() =>
										void ask(() => documentActions.rename(row.id, row.label))
									}
								>
									<Pencil aria-hidden />
								</Button>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={`Share ${row.label}`}
									title="Share"
									onClick={() => {
										onLeave(false);
										onShare(row);
									}}
								>
									<Share aria-hidden />
								</Button>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={`Delete ${row.label}`}
									title="Delete"
									className="hover:text-[var(--color-danger)]"
									onClick={() =>
										void ask(() => documentActions.remove(row.id, row.label))
									}
								>
									<Trash2 aria-hidden />
								</Button>
							</>
						)}
					</div>
				)}
			</div>
			<div className="flex items-center justify-between gap-[var(--space-2)] border-t border-[var(--color-line)] px-[var(--space-2)] py-[var(--space-2)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
				<Button
					variant="ghost"
					size="sm"
					disabled={documentActions.creating}
					onKeyDown={(event) => {
						if (event.key === "Enter") event.stopPropagation();
					}}
					onClick={() => {
						onLeave(true);
						void documentActions.create();
					}}
				>
					<FilePlus aria-hidden />
					New document
				</Button>
				{canSplit && (
					<span className="hidden pr-[var(--space-2)] sm:inline">
						<kbd className="recto-kbd">⇧↵</kbd> side by side
					</span>
				)}
			</div>
		</Command>
	);
}
