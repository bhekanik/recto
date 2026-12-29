"use client";

import { useAction, useConvex, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
	type LabBaseArgs,
	type LabSource,
	runLabRequest,
} from "@/lib/ai/lab-request";
import { AiRequestOwner } from "@/lib/ai/request-owner";
import {
	NEEDS_EDIT,
	NOT_SYNCED,
	readSyncedSource,
	SWITCH_MODE,
	SYNC_WAIT_MS,
	sleep,
} from "@/lib/ai/synced-source";
import type { EditorHandle } from "@/lib/editor/handle";
import { EDITOR_CHANGE_EVENT, LAB_MARKS_EVENT } from "@/lib/events";
import type { HistoryController } from "@/lib/history/use-document-history";
import { findFlags } from "@/lib/markdown/flags";
import { isShownFormOf } from "@/lib/markdown/normalize";
import type { Mode } from "@/lib/modes/types";
import type { Issue } from "@/lib/proofing/types";
import { toast } from "@/lib/ui/toast";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import { replacing } from "./edits";
import {
	cutRanges,
	cutting,
	decideWalkingCut,
	followReview,
	type LabMarksDetail,
	type LabProposal,
	type LabReview,
	labMarksFor,
	passageScope,
	proposalFor,
	type ReviewPass,
	type TrimTarget,
	toggleCut,
	walkThrough,
} from "./lab";
import {
	closeStop,
	currentStop,
	decideStop,
	flagOfStop,
	forgetFlag,
	lastFinding,
	type MetaphorChoice,
	NEW_WALK,
	onlyNewFlag,
	rememberFlag,
	rememberFlags,
	reworkNote,
	selectStop,
	startWalk,
	stepBack,
	stepNext,
} from "./metaphors";
import { fittingRewrites, type Rewrites, sentencesAt } from "./rewrites";
import {
	emptyWritingState,
	validateWritingState,
	writingStateFor,
} from "./state";
import type { Range, Scope } from "./targets";
import type { AlternativesController } from "./use-alternatives";

type Deps = {
	registry: DocumentModelRegistry;
	activeDocId: Id<"documents"> | null;
	activePaneId: string | null;
	activeMode: Mode;
	/** Effective AI on the writer's own document; off, the Lab does nothing. */
	enabled: boolean;
	/** Changes with each text that this window shows and nobody typed in it. */
	projectionGeneration: string | null;
	getController: () => HistoryController | null;
	alternatives: AlternativesController;
};

export type LabBusy =
	| { kind: "trim"; target: TrimTarget }
	| { kind: "review"; pass: ReviewPass }
	| { kind: "suggest" }
	| { kind: "rewrite" };

const DRAFT_CHANGED =
	"The draft changed, so nothing was replaced. Ask for new suggestions.";
const BUSY = "Assist is already reading the draft.";

/**
 * The Lab on the web (plan 026, rung 11 onward), as `AIController` on the Mac:
 * trim proposals crossed out over the text they were made for, review findings
 * that follow the text, and AI wordings added as alternatives. Nothing here
 * changes the draft except `makeCuts` and the wordings, each one history node.
 */
export function useLab({
	registry,
	activeDocId,
	activePaneId,
	activeMode,
	enabled,
	projectionGeneration,
	getController,
	alternatives,
}: Deps) {
	const runTrim = useAction(api.ai.lab.run);
	const runReview = useAction(api.ai.lab.review);
	const runAlternatives = useAction(api.ai.lab.alternatives);
	const runRewrite = useAction(api.ai.lab.rewrite);
	const acknowledgeRun = useMutation(api.ai.runs.acknowledge);
	const convex = useConvex();
	const ownerRef = useRef(new AiRequestOwner());
	const documentRef = useRef(activeDocId);
	documentRef.current = activeDocId;
	const alternativesRef = useRef(alternatives);
	alternativesRef.current = alternatives;

	const [busy, setBusyState] = useState<LabBusy | null>(null);
	// Read synchronously so two quick commands cannot both start a pass.
	const busyRef = useRef<LabBusy | null>(null);
	const setBusy = useCallback((next: LabBusy | null) => {
		busyRef.current = next;
		setBusyState(next);
	}, []);
	const [proposal, setProposalState] = useState<LabProposal | null>(null);
	const proposalRef = useRef<LabProposal | null>(null);
	const setProposal = useCallback((next: LabProposal | null) => {
		proposalRef.current = next;
		setProposalState(next);
	}, []);
	const [review, setReviewState] = useState<LabReview | null>(null);
	const reviewRef = useRef<LabReview | null>(null);
	const setReview = useCallback((next: LabReview | null) => {
		reviewRef.current = next;
		setReviewState(next);
	}, []);

	const answersRef = useRef(new Map<string, readonly string[]>());

	const resolve = useCallback((): {
		handle: EditorHandle;
		controller: HistoryController;
	} | null => {
		if (!activeDocId || activeMode === "preview") return null;
		const handle = registry.getPrimaryHandle(activeDocId, activePaneId);
		const controller = getController();
		return handle && controller ? { handle, controller } : null;
	}, [registry, activeDocId, activePaneId, activeMode, getController]);

	// Another document, or AI turned off: whatever the Lab was doing goes.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the document and the gate are the signals; the setters are stable
	useEffect(() => {
		ownerRef.current.supersede();
		setBusy(null);
		setProposal(null);
		setReview(null);
		answersRef.current.clear();
	}, [activeDocId, enabled]);

	useEffect(
		() => () => {
			ownerRef.current.supersede();
		},
		[],
	);

	/**
	 * Push this device's edits and name the synced head, as the Mac's
	 * `AIClient.source` does: the server reads the Lab's text at that node.
	 * Another device's text stays held, and a pass that stores its answer does
	 * not start on it.
	 */
	const source = useCallback(
		(signal: AbortSignal, options?: { storesAnswer?: boolean }) =>
			readSyncedSource(resolve, signal, options),
		[resolve],
	);

	const savedAs = useCallback(
		async (
			shown: string,
			{ signal, isQuiet }: { signal: AbortSignal; isQuiet: boolean },
		): Promise<LabSource | { error: string }> => {
			const deadline = Date.now() + SYNC_WAIT_MS;
			while (!signal.aborted) {
				const controller = resolve()?.controller;
				if (!controller) break;
				const isWriting = () =>
					controller.hasPendingWrites || controller.hasQueuedWrites();
				if (!isQuiet && !isWriting()) controller.flush({ typedOnly: true });
				const sourceNodeId = controller.getHeadNodeId();
				const saved = controller.getRecordedText();
				if (
					sourceNodeId &&
					saved !== null &&
					!isWriting() &&
					!controller.hasPendingDraft()
				)
					return isShownFormOf(shown, saved)
						? { sourceNodeId, markdown: shown, saved }
						: { error: NEEDS_EDIT };
				if (Date.now() >= deadline) break;
				await sleep(100);
			}
			return { error: NOT_SYNCED };
		},
		[resolve],
	);

	const request = useCallback(
		<T>(
			documentId: Id<"documents">,
			call: (args: LabBaseArgs, source: LabSource) => Promise<T>,
			read: (signal: AbortSignal) => ReturnType<typeof source> = (signal) =>
				source(signal),
		) =>
			runLabRequest(
				{
					owner: ownerRef.current,
					documentId,
					currentDocumentId: () => documentRef.current,
					source: read,
					latestRun: async () =>
						await convex.query(api.ai.runs.latestRecoverable, {
							documentId,
							kind: "lab",
						}),
					acknowledge: async (requestId) =>
						(await acknowledgeRun({ requestId })).acknowledged,
				},
				call,
			),
		[convex, acknowledgeRun, source],
	);

	/** Whether a pass may start now; says why not when it may not. */
	const canStart = useCallback(
		(say = toast): Id<"documents"> | null => {
			if (!enabled || !activeDocId) return null;
			if (!resolve()) {
				say(SWITCH_MODE, "info");
				return null;
			}
			if (busyRef.current) {
				say(BUSY, "info");
				return null;
			}
			return activeDocId;
		},
		[enabled, activeDocId, resolve],
	);

	const live = useCallback(
		() => resolve()?.handle.getCanonicalMarkdown() ?? null,
		[resolve],
	);

	const trim = useCallback(
		async (target: TrimTarget) => {
			const documentId = canStart();
			if (!documentId) return;
			setBusy({ kind: "trim", target });
			await alternativesRef.current.keep();
			setProposal(null);
			if (reviewRef.current?.walk) setReview(null);
			const outcome = await request(documentId, (args) =>
				runTrim({ ...args, target }),
			);
			if (outcome.status === "stale") return;
			setBusy(null);
			if (outcome.status === "failed") {
				toast(outcome.message, "error");
				return;
			}
			if (live() !== outcome.source.markdown) {
				toast(
					"The draft changed while Assist read it, so nothing is shown. Run it again.",
					"info",
				);
				return;
			}
			const next = proposalFor(
				target,
				outcome.source.markdown,
				outcome.result.cuts,
				outcome.result.dropped,
			);
			if (!next) toast("Nothing to cut. The draft is already tight.", "info");
			setProposal(next);
		},
		[canStart, setBusy, setProposal, setReview, request, runTrim, live],
	);

	const reviewPass = useCallback(
		async (pass: ReviewPass) => {
			const documentId = canStart();
			if (!documentId) return;
			setBusy({ kind: "review", pass });
			await alternativesRef.current.keep();
			if (pass === "metaphors") setProposal(null);
			const outcome = await request(documentId, (args) =>
				runReview({ ...args, pass }),
			);
			if (outcome.status === "stale") return;
			setBusy(null);
			if (outcome.status === "failed") {
				toast(outcome.message, "error");
				return;
			}
			const { result, source: read } = outcome;
			const fits = (range: Range) =>
				range.from >= 0 &&
				range.to > range.from &&
				range.to <= read.markdown.length;
			const made: LabReview = {
				pass,
				assessment: result.assessment,
				findings: result.findings.filter(fits),
				opening:
					result.opening && fits(result.opening)
						? { from: result.opening.from, to: result.opening.to }
						: null,
				openings: result.openings,
				dropped: result.dropped,
				text: read.markdown,
				...(pass === "metaphors" ? { walk: NEW_WALK } : {}),
			};
			if (made.walk && made.findings.length === 0) {
				toast("Assist found no metaphors.", "info");
				setReview(null);
				return;
			}
			// The draft may have moved on while the pass ran; carry the ranges over.
			setReview(followReview(made, live() ?? read.markdown));
		},
		[canStart, setBusy, setProposal, setReview, request, runReview, live],
	);

	/** Ask for other wordings of `range`; they join its alternatives as the AI's. */
	const suggest = useCallback(
		async (range: Range, scope: Scope) => {
			const documentId = canStart();
			if (!documentId) return;
			setBusy({ kind: "suggest" });
			const placeIn = alternativesRef.current.follow(range);
			await alternativesRef.current.keep();
			let place = range;
			const outcome = await request(
				documentId,
				async (args, read) => {
					const found = placeIn(read.markdown);
					if (!found) throw new ConvexError({ code: "document_changed" });
					place = found;
					return await runAlternatives({
						...args,
						passage: read.markdown.slice(place.from, place.to),
						passageFrom: place.from,
						scope,
					});
				},
				(signal) => source(signal, { storesAnswer: true }),
			);
			if (outcome.status === "stale") return;
			setBusy(null);
			if (outcome.status === "failed") {
				toast(outcome.message, "error");
				return;
			}
			const wordings = outcome.result.alternatives;
			if (wordings.length === 0) {
				toast("No other wordings found for this passage.", "info");
				return;
			}
			alternativesRef.current.addSuggested(
				wordings,
				scope,
				place,
				outcome.source.markdown,
			);
		},
		[canStart, setBusy, request, runAlternatives, source],
	);

	const sentenceWith = useCallback(
		(issue: Issue) => {
			const draft = live() ?? "";
			const marked = resolve()?.handle.checks?.rangeIn(issue.id, draft);
			const range = marked && sentencesAt(draft, marked);
			if (!range) return null;
			const passage = draft.slice(range.from, range.to);
			const problem = `${issue.message} (${issue.text})`.slice(0, 1_000);
			const key = JSON.stringify([passage, problem]);
			return { draft, range, passage, problem, key };
		},
		[live, resolve],
	);

	const recallRewrites = useCallback(
		(issue: Issue): Rewrites | null => {
			if (!enabled || !activeDocId || answersRef.current.size === 0)
				return null;
			const sentence = sentenceWith(issue);
			const answer = sentence && answersRef.current.get(sentence.key);
			if (!answer) return null;
			const { draft, range, passage } = sentence;
			const texts = fittingRewrites(draft, range, answer);
			return {
				documentId: activeDocId,
				draft,
				passage,
				from: range.from,
				texts,
			};
		},
		[enabled, activeDocId, sentenceWith],
	);

	const rewriteIssue = useCallback(
		async (
			issue: Issue,
			{ isQuiet }: { isQuiet: boolean },
		): Promise<Rewrites | null> => {
			const say: typeof toast = (...args) => {
				if (!isQuiet) toast(...args);
			};
			const documentId = canStart(say);
			if (!documentId) return null;
			setBusy({ kind: "rewrite" });
			if (!isQuiet) await alternativesRef.current.keep();
			const sentence = sentenceWith(issue);
			if (!sentence) {
				setBusy(null);
				say("This passage cannot be rewritten here. Edit it instead.", "info");
				return null;
			}
			const { draft, range, passage, problem, key } = sentence;
			const outcome = await request(
				documentId,
				(args) =>
					runRewrite({
						...args,
						passage,
						passageFrom: range.from,
						problem,
					}),
				(signal) => savedAs(draft, { signal, isQuiet }),
			);
			if (outcome.status === "stale") return null;
			setBusy(null);
			if (outcome.status === "failed") {
				say(outcome.message, outcome.message === NEEDS_EDIT ? "info" : "error");
				return null;
			}
			answersRef.current.set(key, outcome.result.rewrites);
			if (live() !== draft) {
				say(DRAFT_CHANGED, "info");
				return null;
			}
			const texts = fittingRewrites(draft, range, outcome.result.rewrites);
			return { documentId, draft, passage, from: range.from, texts };
		},
		[canStart, setBusy, sentenceWith, live, request, runRewrite, savedAs],
	);

	const isCurrentRewrite = useCallback(
		({ documentId, draft }: Rewrites) =>
			documentRef.current === documentId && live() === draft,
		[live],
	);

	const applyRewrite = useCallback(
		({ documentId, draft, passage, from }: Rewrites, text: string): boolean => {
			const target = resolve();
			if (!target) return false;
			if (
				documentRef.current !== documentId ||
				target.handle.getCanonicalMarkdown() !== draft
			) {
				toast(DRAFT_CHANGED, "info");
				return false;
			}
			const to = from + passage.length;
			const result = replacing(
				writingStateFor(draft, target.controller) ?? emptyWritingState(),
				draft,
				{ from, to },
				text,
			);
			if (!result) {
				toast(
					"That wording would break the formatting around it, so nothing was replaced.",
					"error",
				);
				return false;
			}
			target.controller.commitWriting(
				JSON.stringify(validateWritingState(result.state, result.markdown)),
				result.markdown,
			);
			target.handle.importMarkdownCaret?.(
				result.markdown,
				result.markdown.length - (draft.length - to),
			);
			return true;
		},
		[resolve],
	);

	/** Control-Shift-G: open the alternatives where the caret is and ask the AI. */
	const suggestAtCaret = useCallback(() => {
		if (!enabled) return;
		const panel = alternativesRef.current;
		const targets = panel.targets ?? panel.open();
		const range = targets?.ranges[targets.initial];
		if (!targets || !range) return;
		void suggest(range, targets.initial);
	}, [enabled, suggest]);

	// MARK: - Trim proposal

	const jump = useCallback(
		(range: Range) => {
			const handle = resolve()?.handle;
			if (!handle) return;
			handle.showRange?.(range.from, range.to);
			handle.focus();
		},
		[resolve],
	);

	const toggle = useCallback(
		(index: number) => {
			const current = proposalRef.current;
			if (current) setProposal(toggleCut(current, index));
		},
		[setProposal],
	);

	const walk = useCallback(() => {
		const current = proposalRef.current;
		if (!current) return;
		const next = walkThrough(current);
		setProposal(next);
		const cut = next.walking === null ? undefined : next.cuts[next.walking];
		if (cut) jump(cut);
	}, [setProposal, jump]);

	const decide = useCallback(
		(keep: boolean) => {
			const current = proposalRef.current;
			if (!current) return;
			const next = decideWalkingCut(current, keep);
			setProposal(next);
			const cut = next.walking === null ? undefined : next.cuts[next.walking];
			if (cut) jump(cut);
		},
		[setProposal, jump],
	);

	/**
	 * Delete what is still crossed out as one history node, only while the draft is
	 * exactly the text the Lab read; writing state follows each deletion.
	 */
	const makeCuts = useCallback(async () => {
		const current = proposalRef.current;
		if (!current) return;
		setProposal(null);
		const ranges = cutRanges(current);
		if (ranges.length === 0) return;
		await alternativesRef.current.keep();
		const target = resolve();
		if (!target) {
			toast(SWITCH_MODE, "info");
			return;
		}
		target.controller.flush({ typedOnly: true });
		const markdown = target.handle.getCanonicalMarkdown();
		if (markdown !== current.base) {
			toast("The draft changed since this review. Run it again.", "error");
			return;
		}
		const result = cutting(
			writingStateFor(markdown, target.controller) ?? emptyWritingState(),
			current.base,
			ranges,
		);
		if (!result) {
			toast(
				"These cuts would break the formatting around them, so nothing was cut.",
				"error",
			);
			return;
		}
		target.controller.commitWriting(
			JSON.stringify(validateWritingState(result.state, result.markdown)),
			result.markdown,
		);
	}, [resolve, setProposal]);

	const dismissProposal = useCallback(() => setProposal(null), [setProposal]);

	// MARK: - Review

	const dismissReview = useCallback(() => setReview(null), [setReview]);

	const dismissFinding = useCallback(
		(index: number) => {
			const current = reviewRef.current;
			if (!current?.findings[index]) return;
			setReview({
				...current,
				findings: current.findings.filter((_, other) => other !== index),
			});
		},
		[setReview],
	);

	const showFinding = useCallback(
		(index: number) => {
			const finding = reviewRef.current?.findings[index];
			if (finding) jump(finding);
		},
		[jump],
	);

	/** The review on the live text, so its ranges are the draft's now. */
	const currentReview = useCallback((): LabReview | null => {
		const current = reviewRef.current;
		const text = live();
		if (!current || text === null) return null;
		const followed = followReview(current, text);
		if (followed !== current) setReview(followed);
		return followed;
	}, [live, setReview]);

	/**
	 * Add the finding's suggestion as an AI wording of its passage and open the
	 * alternatives there, so it is compared in place, not applied.
	 */
	const compareFinding = useCallback(
		async (index: number) => {
			await alternativesRef.current.keep();
			const current = currentReview();
			const finding = current?.findings[index];
			if (!current || !finding?.suggestion) return;
			const scope = passageScope(current.text.slice(finding.from, finding.to));
			if (
				alternativesRef.current.addSuggested(
					[finding.suggestion],
					scope,
					finding,
					current.text,
				)
			)
				alternativesRef.current.openAt(finding, scope);
		},
		[currentReview],
	);

	const compareOpenings = useCallback(async () => {
		await alternativesRef.current.keep();
		const current = currentReview();
		const opening = current?.opening;
		if (!current || !opening || current.openings.length === 0) return;
		if (
			alternativesRef.current.addSuggested(
				current.openings,
				"paragraph",
				opening,
				current.text,
			)
		)
			alternativesRef.current.openAt(opening, "paragraph");
	}, [currentReview]);

	// MARK: - Metaphors

	const walkMetaphors = useCallback(() => {
		const current = currentReview();
		if (current)
			setReview(rememberFlags(startWalk(current), findFlags(current.text)));
		else toast(SWITCH_MODE, "info");
	}, [currentReview, setReview]);

	const seenStopRef = useRef<number | null>(null);
	seenStopRef.current = review?.walk?.at ?? null;
	const skipNextRevealRef = useRef(false);

	const previousMetaphor = useCallback(() => {
		const current = currentReview();
		if (current) setReview(stepBack(current));
	}, [currentReview, setReview]);

	const nextMetaphor = useCallback(() => {
		const current = currentReview();
		if (current) setReview(stepNext(current));
	}, [currentReview, setReview]);

	const selectMetaphor = useCallback(
		(group: number, opts?: { reveal?: boolean }) => {
			const current = currentReview();
			if (!current) {
				toast(SWITCH_MODE, "info");
				return;
			}
			if (opts?.reveal === false) skipNextRevealRef.current = true;
			setReview(
				rememberFlags(selectStop(current, group), findFlags(current.text)),
			);
		},
		[currentReview, setReview],
	);

	const closeMetaphorStop = useCallback(() => {
		const current = currentReview();
		if (current) setReview(closeStop(current));
	}, [currentReview, setReview]);

	const revealMetaphor = useCallback(() => {
		resolve()?.handle.metaphor?.reveal();
	}, [resolve]);

	const decideMetaphor = useCallback(
		(choice: MetaphorChoice) => {
			const handle = resolve()?.handle;
			const seen = seenStopRef.current;
			const current = currentReview();
			if (!handle || !current) {
				toast(SWITCH_MODE, "info");
				return;
			}
			const stop = currentStop(current);
			if (seen === null) return;
			if (stop?.group !== seen) {
				toast("That metaphor is gone, so nothing was decided.", "info");
				return;
			}
			const note = reworkNote(current, stop);
			let flagged = flagOfStop(current, stop, findFlags(current.text));
			if (choice === "keep" && flagged !== -1) handle.flags?.remove(flagged);
			if (choice === "rework" && flagged === -1) {
				const last = lastFinding(stop);
				const at =
					(last && handle.metaphor?.flagPlace(current.text, last, note)) ??
					null;
				flagged = at === null ? -1 : (handle.flags?.insertAt(at, note) ?? -1);
				if (flagged === -1) {
					toast(
						"This passage could not be flagged. Edit it in place.",
						"error",
					);
					return;
				}
			}
			const followed = followReview(current, live() ?? current.text);
			const next = decideStop(
				choice === "rework"
					? rememberFlag(
							followed,
							stop,
							onlyNewFlag(current.text, followed.text, note) ??
								findFlags(followed.text)[flagged],
						)
					: forgetFlag(followed, stop),
				choice,
				stop.group,
			);
			setReview(next);
			if (!currentStop(next)) handle.focus();
		},
		[resolve, currentReview, live, setReview],
	);

	// MARK: - Following the text

	/**
	 * The proposal belongs to the text it was made for; any other text drops
	 * it. A review's findings follow the text instead.
	 */
	const followText = useCallback(() => {
		const current = proposalRef.current;
		const shown = reviewRef.current;
		if (!current && !shown) return;
		const text = live();
		if (text === null) return;
		if (current && current.base !== text) setProposal(null);
		if (shown) {
			const followed = followReview(shown, text);
			if (followed !== shown) setReview(followed);
		}
	}, [live, setProposal, setReview]);

	useEffect(() => {
		if (!activeDocId) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const onChange = (event: Event) => {
			const { documentId } = (event as CustomEvent<{ documentId: string }>)
				.detail;
			if (documentId !== activeDocId) return;
			clearTimeout(timer);
			timer = setTimeout(followText, 100);
		};
		window.addEventListener(EDITOR_CHANGE_EVENT, onChange);
		return () => {
			clearTimeout(timer);
			window.removeEventListener(EDITOR_CHANGE_EVENT, onChange);
		};
	}, [activeDocId, followText]);

	// Undo, redo, the Lab's own commits and another device change the text
	// without an edit event.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the projection is the signal; followText reads the live text
	useEffect(() => {
		followText();
	}, [projectionGeneration]);

	// A click in a crossed-out cut keeps its words; a click in a kept one cuts them
	// again. Only the active pane draws cuts, so listening on the document
	// survives the editor remounting on a mode switch.
	const hasProposal = proposal !== null;
	useEffect(() => {
		if (!hasProposal) return;
		const onClick = (event: MouseEvent) => {
			const cut =
				event.target instanceof Element
					? event.target.closest("[data-lab-cut]")
					: null;
			const index = Number(cut?.getAttribute("data-lab-cut"));
			if (cut && Number.isInteger(index)) toggle(index);
		};
		document.addEventListener("click", onClick);
		return () => document.removeEventListener("click", onClick);
	}, [hasProposal, toggle]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a pane or mode change is a new editor that needs the marks again
	useEffect(() => {
		if (!activeDocId) return;
		window.dispatchEvent(
			new CustomEvent<LabMarksDetail>(LAB_MARKS_EVENT, {
				detail: {
					documentId: activeDocId,
					marks: labMarksFor(proposal, review),
				},
			}),
		);
	}, [activeDocId, activePaneId, activeMode, proposal, review]);

	const hasMetaphors = Boolean(review?.walk);
	useEffect(() => {
		if (!hasMetaphors) return;
		const onClick = (event: MouseEvent) => {
			if (event.defaultPrevented || event.button !== 0) return;
			const selection = window.getSelection();
			if (selection && !selection.isCollapsed) return;
			const mark =
				event.target instanceof Element
					? event.target.closest("[data-metaphor-group]")
					: null;
			if (!mark) return;
			const group = Number(mark.getAttribute("data-metaphor-group"));
			if (!Number.isInteger(group) || seenStopRef.current === group) return;
			selectMetaphor(group, { reveal: false });
		};
		document.addEventListener("click", onClick);
		return () => document.removeEventListener("click", onClick);
	}, [hasMetaphors, selectMetaphor]);

	const walkingAt = review?.walk?.at ?? null;
	useEffect(() => {
		if (walkingAt === null) return;
		if (skipNextRevealRef.current) {
			skipNextRevealRef.current = false;
			return;
		}
		resolve()?.handle.metaphor?.reveal();
	}, [walkingAt, resolve]);

	return {
		busy,
		proposal,
		review,
		trim,
		startReview: reviewPass,
		suggest,
		suggestAtCaret,
		rewriteIssue,
		recallRewrites,
		isCurrentRewrite,
		applyRewrite,
		toggle,
		walk,
		decide,
		makeCuts,
		dismissProposal,
		dismissReview,
		dismissFinding,
		showFinding,
		compareFinding,
		compareOpenings,
		walkMetaphors,
		previousMetaphor,
		nextMetaphor,
		selectMetaphor,
		closeMetaphorStop,
		revealMetaphor,
		decideMetaphor,
	};
}

export type LabController = ReturnType<typeof useLab>;
