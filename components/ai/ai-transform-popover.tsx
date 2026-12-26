"use client";

import { Command } from "cmdk";
import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	instructionLabel,
	TRANSFORM_PRESETS,
	type TransformPresetId,
} from "@/lib/ai/instructions";
import { transformWarnings } from "@/lib/ai/transform-checks";
import type {
	AiTransformSnapshot,
	AiTransformState,
} from "@/lib/ai/use-ai-transform";

const HEADING =
	"[&_[cmdk-group-heading]]:px-[var(--space-2)] [&_[cmdk-group-heading]]:pt-[var(--space-3)] [&_[cmdk-group-heading]]:pb-[var(--space-1)] [&_[cmdk-group-heading]]:text-[0.6875rem] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.08em] [&_[cmdk-group-heading]]:text-[var(--color-ink-tertiary)]";

const ITEM =
	"recto-item flex cursor-pointer items-center gap-[var(--space-2)] px-[var(--space-2)] py-[var(--space-2)] text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]";

export type AiTransformRequest = {
	instruction: string;
	instructionLabel: string;
	snapshot: AiTransformSnapshot;
};

function passageEnds(text: string): string {
	const passage = text.trim().replace(/\s+/g, " ");
	if (passage.length <= 140) return passage;
	const start = passage.slice(0, 80).replace(/\s\S*$/, "");
	const end = passage.slice(-50).replace(/^\S*\s/, "");
	return `${start} … ${end}`;
}

type Props = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The selected span + its offsets, captured when the popover opened. */
	selection: AiTransformSnapshot | null;
	state: AiTransformState;
	onRun: (req: AiTransformRequest) => void;
	onAccept: () => void;
	onReject: () => void;
	onCancel: () => void;
	onReconcile: () => void;
};

/**
 * ⌘K-style instruction picker for the reversible AI transform (plan 009, Phase A).
 * Lists presets + a free-text instruction; streams the result inline; in
 * "pending" mode shows an accept/reject control. Composed from cmdk + the shared
 * panel tokens (mirrors components/command-palette.tsx). Mounted only when AI is
 * enabled.
 */
export function AiTransformPopover({
	open,
	onOpenChange,
	selection,
	state,
	onRun,
	onAccept,
	onReject,
	onCancel,
	onReconcile,
}: Props) {
	const [query, setQuery] = useState("");
	const [presetId, setPresetId] = useState<TransformPresetId>();
	const lastRequestRef = useRef<AiTransformRequest | null>(null);
	const popupRef = useRef<HTMLDivElement | null>(null);
	const closeRef = useRef<HTMLButtonElement | null>(null);
	const restoreFocusRef = useRef<HTMLElement | null>(null);
	const activeElement = globalThis.document?.activeElement;
	if (
		open &&
		!restoreFocusRef.current &&
		activeElement &&
		activeElement instanceof globalThis.HTMLElement
	) {
		restoreFocusRef.current = activeElement;
	}

	const close = useCallback(() => onOpenChange(false), [onOpenChange]);

	// Reset the input each time it opens.
	useEffect(() => {
		if (open) setQuery("");
	}, [open]);

	const dismiss = useCallback(() => {
		if (state.status === "streaming") onCancel();
		else if (state.awaitingDecision) onReject();
		close();
	}, [close, onCancel, onReject, state.awaitingDecision, state.status]);

	if (!selection) return null;

	const run = (
		instruction: string,
		label: string,
		preset?: TransformPresetId,
	) => {
		if (!instruction.trim()) return;
		setPresetId(preset);
		const request = {
			instruction,
			instructionLabel: label,
			snapshot: selection,
		};
		lastRequestRef.current = request;
		onRun(request);
	};

	const streaming = state.status === "streaming";
	const showPicker = state.status === "idle";
	// Only once the text is final: a half-streamed rewrite trips every check.
	const warnings = state.awaitingDecision
		? transformWarnings({
				presetId,
				original: selection.selection,
				rewritten: state.partial,
			})
		: [];

	return (
		<Dialog
			open={open}
			onOpenChangeComplete={(nextOpen) => {
				if (!nextOpen) restoreFocusRef.current = null;
			}}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					const restoreFocus = restoreFocusRef.current;
					dismiss();
					queueMicrotask(() => restoreFocus?.focus());
				}
			}}
		>
			<DialogContent
				showCloseButton={false}
				ref={popupRef}
				className="recto-panel top-[min(18vh,7rem)] block translate-y-0 overflow-hidden p-0 ring-0 sm:max-w-lg"
				initialFocus={() =>
					popupRef.current?.querySelector<HTMLElement>(
						"[data-ai-initial-focus]",
					) ?? closeRef.current
				}
				finalFocus={restoreFocusRef}
			>
				<DialogTitle className="sr-only">Rewrite selection</DialogTitle>
				<DialogClose
					ref={closeRef}
					autoFocus
					aria-label="Close"
					className="absolute top-3 right-3 z-20 grid size-6 place-items-center text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink-primary)]"
				>
					<X aria-hidden className="size-4" />
				</DialogClose>
				{showPicker ? (
					<Command className="w-full" loop>
						<div className="border-b border-[var(--color-line)] px-[var(--space-4)]">
							<Command.Input
								data-ai-initial-focus
								value={query}
								onValueChange={setQuery}
								placeholder="Say what to change, or choose below"
								autoFocus
								onKeyDown={(e) => {
									// Enter on free text with no matching item runs it verbatim.
									if (e.key === "Enter" && query.trim()) {
										const hasPreset = TRANSFORM_PRESETS.some((p) =>
											p.label
												.toLowerCase()
												.includes(query.trim().toLowerCase()),
										);
										if (!hasPreset) {
											e.preventDefault();
											run(query.trim(), instructionLabel({ freeText: query }));
										}
									}
								}}
								className="h-14 w-full bg-transparent pr-[var(--space-8)] text-[length:var(--text-ui)] leading-[var(--leading-ui)] text-[var(--color-ink-primary)] outline-none placeholder:text-[var(--color-ink-tertiary)]"
							/>
						</div>
						<Command.List className="max-h-[22rem] overflow-y-auto p-[var(--space-1)]">
							<Command.Group heading="Presets" className={HEADING}>
								{TRANSFORM_PRESETS.map((preset) => (
									<Command.Item
										key={preset.id}
										value={`${preset.label} ${preset.id}`}
										onSelect={() => run(preset.prompt, preset.label, preset.id)}
										className={ITEM}
									>
										<span className="flex-1 text-[var(--color-ink-primary)]">
											{preset.label}
										</span>
									</Command.Item>
								))}
							</Command.Group>
							{query.trim() && (
								<Command.Group heading="Custom" className={HEADING}>
									<Command.Item
										value={`custom-instruction ${query}`}
										onSelect={() =>
											run(query.trim(), instructionLabel({ freeText: query }))
										}
										className={ITEM}
									>
										<span className="flex-1 truncate text-[var(--color-ink-primary)]">
											Run: “{query.trim()}”
										</span>
									</Command.Item>
								</Command.Group>
							)}
						</Command.List>
						<div className="border-t border-[var(--color-line)] px-[var(--space-4)] py-[var(--space-2)] text-[0.6875rem] text-[var(--color-ink-tertiary)]">
							<p className="line-clamp-3 break-words text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]">
								“{passageEnds(selection.selection)}”
							</p>
							<p>
								{selection.selection.length.toLocaleString()} characters
								selected. You can always undo.
							</p>
						</div>
					</Command>
				) : (
					<div className="flex flex-col">
						<div className="border-b border-[var(--color-line)] px-[var(--space-4)] py-[var(--space-3)]">
							<span className="text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-secondary)]">
								{streaming
									? "Rewriting…"
									: state.status === "outcome-unknown"
										? "Rewrite status unknown"
										: state.status === "error"
											? "Rewrite failed"
											: "Suggested rewrite"}
							</span>
						</div>
						<div className="max-h-[22rem] overflow-y-auto px-[var(--space-4)] py-[var(--space-3)]">
							{state.status === "error" ||
							state.status === "outcome-unknown" ? (
								<p className="text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]">
									{state.error}
								</p>
							) : (
								<p className="whitespace-pre-wrap text-[length:var(--text-ui-sm)] leading-[var(--leading-ui)] text-[var(--color-ink-primary)]">
									{state.partial || "…"}
								</p>
							)}
						</div>
						{warnings.length > 0 && (
							<ul
								aria-label="Checks on this suggestion"
								className="border-t border-[var(--color-line)] px-[var(--space-4)] py-[var(--space-2)] text-[0.6875rem] leading-[var(--leading-ui)] text-[var(--color-ink-secondary)]"
							>
								{warnings.map((warning) => (
									<li key={warning}>{warning}</li>
								))}
							</ul>
						)}
						<div className="flex items-center justify-end gap-[var(--space-2)] border-t border-[var(--color-line)] px-[var(--space-4)] py-[var(--space-2)]">
							{streaming && (
								<button
									data-ai-initial-focus
									type="button"
									onClick={onCancel}
									className="recto-item rounded-[var(--radius-sm)] px-[var(--space-3)] py-1.5 text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]"
								>
									Cancel
								</button>
							)}
							{state.awaitingDecision && (
								<>
									<button
										type="button"
										onClick={() => {
											onReject();
											close();
										}}
										className="recto-item rounded-[var(--radius-sm)] px-[var(--space-3)] py-1.5 text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]"
									>
										Put it back
									</button>
									<button
										type="button"
										onClick={() => {
											onAccept();
											close();
										}}
										className="recto-item rounded-[var(--radius-sm)] bg-[var(--color-bg-hover)] px-[var(--space-3)] py-1.5 text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-primary)]"
									>
										Keep
									</button>
								</>
							)}
							{state.status === "error" && (
								<button
									type="button"
									onClick={close}
									className="recto-item rounded-[var(--radius-sm)] px-[var(--space-3)] py-1.5 text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]"
								>
									Close
								</button>
							)}
							{state.status === "error" && state.canRetry && (
								<button
									data-ai-initial-focus
									type="button"
									onClick={() => {
										if (lastRequestRef.current) onRun(lastRequestRef.current);
									}}
									className="recto-item rounded-[var(--radius-sm)] bg-[var(--color-bg-hover)] px-[var(--space-3)] py-1.5 text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-primary)]"
								>
									Try again
								</button>
							)}
							{state.status === "outcome-unknown" && (
								<button
									type="button"
									onClick={onReconcile}
									className="recto-item rounded-[var(--radius-sm)] bg-[var(--color-bg-hover)] px-[var(--space-3)] py-1.5 text-[length:var(--text-ui-sm)] font-medium text-[var(--color-ink-primary)]"
								>
									Check status
								</button>
							)}
							{state.status === "committed" && !state.awaitingDecision && (
								<button
									type="button"
									onClick={close}
									className="recto-item rounded-[var(--radius-sm)] px-[var(--space-3)] py-1.5 text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]"
								>
									Done
								</button>
							)}
						</div>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
