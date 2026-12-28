"use client";

import { useAuth } from "@clerk/nextjs";
import { Command } from "cmdk";
import { useConvex } from "convex/react";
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
import type { Searchable } from "@/lib/keyboard/palette-search";
import { useLiveQuery } from "@/lib/live-query/use-live-query";
import { suggestionScope } from "@/lib/review/suggestion-drafts";
import {
	documentMatcher,
	SEARCH_BATCH_SIZE,
	searchWords,
} from "@/lib/studio/document-search";
import type { useDocumentActions } from "@/lib/studio/use-document-actions";
import { loadDraft } from "@/lib/sync/draft-buffer";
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

function useDocumentSearch(
	library: { owned: Row[]; shared: Row[] },
	text: string,
) {
	const { workspace, registry, getDocumentSync } = useWorkspace();
	const { userId } = useAuth();
	const client = useConvex();
	const [attempt, retry] = useState(0);
	const hasQuery = text.length > 0;
	const candidates = useMemo(() => {
		if (!hasQuery || !userId) return [];
		return [...library.owned, ...library.shared].map((row) => {
			const sync = getDocumentSync(row.id);
			const live =
				sync?.markdown != null
					? (registry
							.getPrimaryHandle(row.id, workspace?.activePaneId ?? null)
							?.getCanonicalMarkdown() ?? sync.markdown)
					: null;
			const scope = row.owned ? row.id : suggestionScope(userId, row.id);
			return { row, local: live ?? loadDraft(scope)?.markdown };
		});
	}, [
		library,
		hasQuery,
		userId,
		registry,
		workspace?.activePaneId,
		getDocumentSync,
	]);
	const search = useMemo(() => {
		const words = searchWords(text);
		const matches = documentMatcher(text);
		const hits = new Set<Id<"documents">>();
		const pendingOwned = new Set<Id<"documents">>();
		const pendingShared: Id<"documents">[] = [];
		if (words.length > 0) {
			for (const { row, local } of candidates) {
				if (matches(row.label, local)) hits.add(row.id);
				else if (local === undefined) {
					if (row.owned) pendingOwned.add(row.id);
					else pendingShared.push(row.id);
				}
			}
		}
		return { hits, pendingOwned, pendingShared, text, attempt };
	}, [candidates, text, attempt]);
	const [result, setResult] = useState<{
		search: typeof search;
		ids: Set<Id<"documents">>;
		failed: boolean;
	}>();
	useEffect(() => {
		if (!search.pendingOwned.size && !search.pendingShared.length) return;
		let cancelled = false;
		const timer = setTimeout(async () => {
			const ids = new Set(search.hits);
			try {
				const fallbackIds: Id<"documents">[] = [];
				if (search.pendingOwned.size > 0) {
					const owned = await client.query(api.review.searchOwnedDocuments, {
						text: search.text,
					});
					if (cancelled) return;
					for (const id of owned.ids) {
						if (search.pendingOwned.has(id)) ids.add(id);
					}
					if (!owned.complete) {
						for (const id of search.pendingOwned) {
							if (!ids.has(id)) fallbackIds.push(id);
						}
					}
				}
				for (const id of search.pendingShared) fallbackIds.push(id);
				for (let start = 0; start < fallbackIds.length; ) {
					const batch = await client.query(api.review.searchDocuments, {
						text: search.text,
						documentIds: fallbackIds.slice(start, start + SEARCH_BATCH_SIZE),
					});
					if (cancelled) return;
					for (const id of batch.ids) ids.add(id);
					if (batch.checked <= 0) {
						setResult({ search, ids, failed: true });
						return;
					}
					start += batch.checked;
				}
				setResult({ search, ids, failed: false });
			} catch {
				if (!cancelled) setResult({ search, ids, failed: true });
			}
		}, 250);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [client, search]);
	const current = result?.search === search ? result : null;
	const searching =
		(search.pendingOwned.size > 0 || search.pendingShared.length > 0) &&
		!current;
	const ids = current?.ids ?? search.hits;
	const rows = useMemo(() => {
		if (!text) return library;
		const match = (row: Row) => ids.has(row.id);
		return {
			owned: library.owned.filter(match),
			shared: library.shared.filter(match),
		};
	}, [library, text, ids]);

	return {
		rows,
		searching,
		failed: current?.failed,
		retry: () => retry((n) => n + 1),
	};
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

	const library = useMemo(() => {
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
		return { owned, shared };
	}, [documents, sharedWithMe]);
	const { rows, searching, failed, retry } = useDocumentSearch(
		library,
		query.trim(),
	);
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
				className={`shrink-0 tabular-nums text-[var(--color-ink-secondary)] ${entry.id === selected && toolsTop !== null ? "invisible min-w-36" : ""}`}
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
					maxLength={512}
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
			{failed && (
				<div className="p-[var(--space-2)]">
					<QueryFailed onRetry={retry}>
						Some documents could not be searched.
					</QueryFailed>
				</div>
			)}
			{searching && (
				<p
					role="status"
					className="px-[var(--space-4)] py-[var(--space-2)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]"
				>
					Searching document text…
				</p>
			)}
			{documents === undefined && unreadLists.length === 0 && (
				<p
					role="status"
					className="px-[var(--space-4)] py-[var(--space-5)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]"
				>
					Loading documents…
				</p>
			)}
			{documents &&
				!searching &&
				!failed &&
				unreadLists.length === 0 &&
				all.length === 0 && (
					<div
						role="status"
						className="flex flex-col items-center gap-[var(--space-2)] px-[var(--space-4)] py-[var(--space-5)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]"
					>
						<p>
							{query.trim()
								? `No document matches "${query.trim()}".`
								: "No documents yet."}
						</p>
						{query.trim() && (
							<Button
								size="sm"
								variant="outline"
								onClick={() => {
									setQuery("");
									inputRef.current?.focus();
								}}
							>
								Clear search
							</Button>
						)}
					</div>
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
