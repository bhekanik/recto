"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Id } from "@/convex/_generated/dataModel";
import type { RelatedPassage } from "@/convex/embeddings";
import { useRag } from "@/lib/ai/use-rag";
import { classifyRefusal } from "@/lib/sync/refusal";

type Props = {
	/** The current document id (excluded from results). */
	activeDocumentId: Id<"documents"> | null;
	/** The whole live draft; the embed run is fenced on it matching the server. */
	getSourceMarkdown: () => string;
	/** What to match against: the section at the caret, else the whole draft. */
	getQueryText: () => string;
	getSourceNodeId: () => string | null;
	/** Open a cited passage: switch to that doc and scroll to charStart. */
	onOpenPassage: (documentId: Id<"documents">, charStart: number) => void;
	onRefresh: () => Promise<void>;
};

type Status = "idle" | "loading" | "ready" | "error";

export function RelatedPassagesPanel({
	activeDocumentId,
	getSourceMarkdown,
	getQueryText,
	getSourceNodeId,
	onOpenPassage,
	onRefresh,
}: Props) {
	const { findRelated } = useRag();
	const [status, setStatus] = useState<Status>("idle");
	const [passages, setPassages] = useState<RelatedPassage[]>([]);
	const [error, setError] = useState<string | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const run = useCallback(async () => {
		abortRef.current?.abort();
		const ac = new AbortController();
		abortRef.current = ac;
		const sourceMarkdown = getSourceMarkdown();
		const text = getQueryText().trim();
		if (!text) {
			setStatus("error");
			setError("Write something first, then look for related passages.");
			return;
		}
		setStatus("loading");
		setError(null);
		try {
			const results = await findRelated({
				documentId: activeDocumentId,
				sourceNodeId: getSourceNodeId(),
				sourceMarkdown,
				queryText: text,
				signal: ac.signal,
			});
			if (ac.signal.aborted) return;
			setPassages(results);
			setStatus("ready");
		} catch (err) {
			if (err instanceof Error && err.name === "AbortError") return;
			setStatus("error");
			setError(classifyRefusal(err).message);
		}
	}, [
		findRelated,
		getSourceMarkdown,
		getQueryText,
		getSourceNodeId,
		activeDocumentId,
	]);

	const runRef = useRef(run);
	runRef.current = run;
	useEffect(() => {
		void runRef.current();
		return () => abortRef.current?.abort();
	}, []);

	return (
		<div
			className="flex flex-col gap-[var(--space-3)] text-[length:var(--text-ui-sm)]"
			aria-live="polite"
		>
			{status === "loading" && (
				<p className="px-[var(--space-1)] py-[var(--space-4)] text-center text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
					Searching your past drafts…
				</p>
			)}
			{status === "error" && (
				<div className="flex flex-col gap-[var(--space-3)]">
					<p role="alert" className="text-[var(--color-ink-secondary)]">
						{error}
					</p>
					<Button
						size="sm"
						variant="outline"
						className="self-start"
						onClick={() => void run()}
					>
						Try again
					</Button>
				</div>
			)}
			{status === "ready" && passages.length === 0 && (
				<div className="flex flex-col gap-[var(--space-3)]">
					<p className="text-[var(--color-ink-secondary)]">
						Nothing related yet. Recto only searches drafts it has read. Add
						this one so other drafts can find it.
					</p>
					<Button
						size="sm"
						variant="outline"
						className="self-start"
						onClick={() => void onRefresh()}
					>
						Add this draft
					</Button>
				</div>
			)}
			{status === "ready" && passages.length > 0 && (
				<ul className="flex flex-col gap-[var(--space-3)]">
					{passages.map((p) => (
						<li key={`${p.documentId}-${p.charStart}-${p.charEnd}`}>
							<button
								type="button"
								onClick={() => onOpenPassage(p.documentId, p.charStart)}
								className="recto-item block w-full rounded-[var(--radius-md)] border border-[var(--color-line)] px-[var(--space-3)] py-[var(--space-2)] text-left"
							>
								<span className="flex items-center justify-between gap-[var(--space-2)]">
									<span className="min-w-0 flex-1 truncate text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-primary)]">
										{p.title}
									</span>
									<span className="shrink-0 text-[0.625rem] text-[var(--color-ink-tertiary)]">
										{Math.round(p.score * 100)}%
									</span>
								</span>
								<span className="mt-1 line-clamp-3 block text-[length:var(--text-ui-sm)] leading-[var(--leading-ui)] text-[var(--color-ink-secondary)]">
									{p.text.trim()}
								</span>
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
