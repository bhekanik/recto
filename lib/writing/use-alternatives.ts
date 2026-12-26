"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { type EditorHandle, SELECTION_NOT_FOUND } from "@/lib/editor/handle";
import type { HistoryController } from "@/lib/history/use-document-history";
import type { Mode } from "@/lib/modes/types";
import { toast } from "@/lib/ui/toast";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import { adding, addingAll, choosing, removing } from "./edits";
import { followThroughBlocks, isSamePassage } from "./follow";
import {
	type AlternativeGroup,
	emptyWritingState,
	followWritingState,
	validateWritingState,
	type WritingState,
	writingStateFor,
} from "./state";
import {
	type AlternativeTargets,
	alternativeTargets,
	articleFix,
	type Range,
	type Scope,
} from "./targets";

type Deps = {
	registry: DocumentModelRegistry;
	activeDocId: Id<"documents"> | null;
	activePaneId: string | null;
	activeMode: Mode;
	getController: () => HistoryController | null;
};

const PASSAGE_CHANGED = "The passage changed. Select it again.";
const NOT_KEPT =
	"The draft changed, so the wording was not kept. Choose it again.";

/** A wording shown in place but not yet kept; `base` is the text under it. */
type Preview = {
	documentId: Id<"documents">;
	head: string | null;
	showing: string;
	state: WritingState;
	groupId: string;
	startId: string;
	shownId: string;
	base: string;
	baseState: WritingState;
	article: { from: number; to: number; text: string } | null;
};

type Article = NonNullable<Preview["article"]>;

function groupIn(state: WritingState, groupId: string) {
	return state.alternatives.find((group) => group.id === groupId);
}

function withGroup(
	state: WritingState,
	group: AlternativeGroup,
): WritingState | null {
	const others = state.alternatives.filter(({ id }) => id !== group.id);
	const isTaken = others.some(
		({ detached, location, length }) =>
			!detached &&
			location < group.location + group.length &&
			group.location < location + length,
	);
	if (isTaken) return null;
	const added = groupIn(state, group.id)?.candidates.filter(
		({ id }) => !group.candidates.some((candidate) => candidate.id === id),
	);
	const candidates = [...group.candidates, ...(added ?? [])];
	return { ...state, alternatives: [...others, { ...group, candidates }] };
}

function previewIn(
	shown: Preview,
	markdown: string,
	state: WritingState,
): { state: WritingState; article: Article | undefined } | null {
	const start = groupIn(shown.baseState, shown.groupId);
	if (!start) return null;
	const passage = {
		from: start.location,
		to: start.location + start.length,
	};
	const now = groupIn(state, shown.groupId);
	const isInPlace = now && !now.detached && now.activeId === shown.startId;
	const place = isInPlace
		? { from: now.location, to: now.location + now.length }
		: followThroughBlocks(shown.base, markdown).words(passage);
	if (!place || !isSamePassage(shown.base, passage, markdown, place))
		return null;
	const placed = withGroup(state, {
		...(isInPlace ? now : start),
		location: place.from,
		length: start.length,
	});
	if (!placed) return null;
	const { article } = shown;
	const shift = place.from - passage.from;
	const isSameArticle =
		article !== null &&
		markdown.slice(Math.max(0, article.from + shift), place.from) ===
			shown.base.slice(article.from, passage.from);
	return {
		state: placed,
		article: isSameArticle
			? { ...article, from: article.from + shift, to: article.to + shift }
			: undefined,
	};
}

/**
 * Alternatives on the web, as on the Mac: wordings are added as one history
 * node each; Up and Down show a wording in place without touching history
 * (a programmatic seed records nothing); keeping commits one structural node
 * with the new writing state; returning to the text keeps what is on show.
 */
export function useAlternatives({
	registry,
	activeDocId,
	activePaneId,
	activeMode,
	getController,
}: Deps) {
	const [targets, setTargets] = useState<AlternativeTargets | null>(null);
	const [preview, setPreview] = useState<Preview | null>(null);
	const previewRef = useRef<Preview | null>(null);
	previewRef.current = preview;
	const targetsRef = useRef<{ made: AlternativeTargets; markdown: string }>(
		null,
	);
	// Bumped after this hook commits, so the panel re-renders and re-derives.
	const [, setRevision] = useState(0);

	const resolve = useCallback((): {
		documentId: Id<"documents">;
		handle: EditorHandle;
		controller: HistoryController;
	} | null => {
		if (!activeDocId || activeMode === "preview") return null;
		const handle = registry.getPrimaryHandle(activeDocId, activePaneId);
		const controller = getController();
		return handle && controller
			? { documentId: activeDocId, handle, controller }
			: null;
	}, [registry, activeDocId, activePaneId, activeMode, getController]);

	const resolveRef = useRef(resolve);
	resolveRef.current = resolve;

	const committedRef = useRef<{
		nodeId: string;
		state: WritingState;
		markdown: string;
	}>(null);
	const stateOn = useCallback(
		(markdown: string, controller: HistoryController): WritingState => {
			const committed = committedRef.current;
			return committed?.nodeId === controller.getHeadNodeId()
				? followWritingState(committed.state, committed.markdown, markdown)
				: (writingStateFor(markdown, controller) ?? emptyWritingState());
		},
		[],
	);

	/** The state on the text on screen, the preview's while one shows. */
	const writing = useCallback((): WritingState => {
		const shown = previewRef.current;
		if (shown) {
			const choice = choosing(
				shown.baseState,
				shown.shownId,
				shown.groupId,
				shown.base,
				shown.article ?? undefined,
			);
			if (choice) return choice.state;
		}
		const target = resolve();
		if (!target) return emptyWritingState();
		return (
			writingStateFor(
				target.handle.getCanonicalMarkdown(),
				target.controller,
			) ?? emptyWritingState()
		);
	}, [resolve]);

	const open = useCallback((): AlternativeTargets | null => {
		const target = resolve();
		if (!target) {
			toast(
				"Preview is read-only. Switch to Rich text, Markdown or Vim to compare wordings.",
				"info",
			);
			return null;
		}
		const { handle } = target;
		const markdown = handle.getCanonicalMarkdown();
		const { anchor, head } = handle.exportCaret();
		const selection = handle.getMarkdownSelection?.() ?? null;
		if (!selection && anchor !== head) {
			toast(SELECTION_NOT_FOUND, "info");
			return null;
		}
		const next = selection ? alternativeTargets(markdown, selection) : null;
		if (!next) {
			toast(
				"Put the caret in a word, or select the passage to compare.",
				"info",
			);
			return null;
		}
		targetsRef.current = { made: next, markdown };
		setTargets(next);
		return next;
	}, [resolve]);

	/** Open the panel on a passage the Lab pointed at, not the caret's. */
	const openAt = useCallback(
		(range: Range, scope: Scope) => {
			const made = { ranges: { [scope]: range }, initial: scope };
			const markdown = resolve()?.handle.getCanonicalMarkdown();
			targetsRef.current = markdown === undefined ? null : { made, markdown };
			setTargets(made);
		},
		[resolve],
	);

	const follow = useCallback(
		(range: Range): ((markdown: string) => Range | null) => {
			const isHere = ({ detached, location, length }: AlternativeGroup) =>
				!detached && location === range.from && location + length === range.to;
			const group =
				writing().alternatives.find(isHere) ??
				previewRef.current?.baseState.alternatives.find(isHere);
			const opened = targetsRef.current;
			const isTarget =
				opened && Object.values(opened.made.ranges).includes(range);
			const before = isTarget
				? opened.markdown
				: (resolve()?.handle.getCanonicalMarkdown() ?? "");
			return (markdown) => {
				const controller = resolveRef.current()?.controller;
				const state = controller && stateOn(markdown, controller);
				if (group) {
					const now = state && groupIn(state, group.id);
					return now && !now.detached
						? { from: now.location, to: now.location + now.length }
						: null;
				}
				const place =
					before === markdown
						? range
						: followThroughBlocks(before, markdown).words(range);
				return place && isSamePassage(before, range, markdown, place)
					? place
					: null;
			};
		},
		[writing, resolve, stateOn],
	);

	const commit = useCallback((state: WritingState, markdown?: string) => {
		const target = resolveRef.current();
		if (!target) return;
		const text = markdown ?? target.handle.getCanonicalMarkdown();
		const valid = validateWritingState(state, text);
		const nodeId = target.controller.commitWriting(
			JSON.stringify(valid),
			markdown,
		);
		committedRef.current = nodeId
			? { nodeId, state: valid, markdown: text }
			: null;
		setRevision((value) => value + 1);
	}, []);

	const isOnScreen = useCallback(
		(shown: Preview): boolean => {
			const target = resolve();
			return (
				target?.documentId === shown.documentId &&
				target.handle.getCanonicalMarkdown() === shown.showing
			);
		},
		[resolve],
	);

	const restore = useCallback(() => {
		const shown = previewRef.current;
		if (!shown) return;
		setPreview(null);
		previewRef.current = null;
		const target = isOnScreen(shown) && resolve();
		if (!target) return;
		const { handle, controller } = target;
		const head = controller.getHeadNodeId();
		const newer =
			head && head !== shown.head ? controller.materializeAt(head) : null;
		handle.seed(newer ?? shown.base, { programmatic: true });
	}, [resolve, isOnScreen]);

	const keep = useCallback(async () => {
		const previewed = previewRef.current;
		if (!previewed) return;
		if (previewed.shownId === previewed.startId) {
			restore();
			return;
		}
		previewRef.current = null;
		setPreview(null);
		const group = groupIn(previewed.baseState, previewed.groupId);
		const wording = group?.candidates.find(
			(c) => c.id === previewed.shownId,
		)?.text;
		if (!group || !wording) return;
		const shown: Preview = {
			...previewed,
			article:
				previewed.article ??
				(await articleFix(previewed.base, group.location, wording)),
		};
		const target = resolveRef.current();
		if (target?.documentId !== shown.documentId) {
			toast(NOT_KEPT, "info");
			return;
		}
		const { handle, controller } = target;
		const live = handle.getCanonicalMarkdown();
		const isShown = live === shown.showing;
		const head = controller.getHeadNodeId();
		const under =
			head !== shown.head ? head && controller.materializeAt(head) : shown.base;
		const markdown = isShown ? under : live;
		const chosenIn = (text: string | null) => {
			const state = text === null ? null : writingStateFor(text, controller);
			const place = text !== null && state && previewIn(shown, text, state);
			const choice =
				place &&
				choosing(
					place.state,
					shown.shownId,
					shown.groupId,
					text,
					place.article,
				);
			return choice
				? {
						state: choice.state,
						text:
							text.slice(0, choice.from) + choice.text + text.slice(choice.to),
					}
				: null;
		};
		const chosen = chosenIn(markdown);
		if (chosen) {
			commit(chosen.state, chosen.text);
			return;
		}
		if (!isShown) {
			const typedOver = followWritingState(shown.state, shown.showing, live);
			const kept = groupIn(typedOver, shown.groupId);
			const newer = chosenIn(under);
			const state = newer
				? followWritingState(newer.state, newer.text, live)
				: writingStateFor(live, controller);
			const merged =
				kept &&
				!kept.detached &&
				live.slice(kept.location, kept.location + kept.length) === wording &&
				state &&
				withGroup(state, kept);
			if (merged) {
				commit(merged);
				return;
			}
		}
		if (isShown) handle.seed(markdown ?? shown.base, { programmatic: true });
		toast(NOT_KEPT, "info");
	}, [commit, restore]);

	const show = useCallback(
		(candidateId: string, groupId: string) => {
			const target = resolve();
			if (!target) return;
			let shown = previewRef.current;
			if (!shown || !isOnScreen(shown)) {
				target.controller.flush();
				const base = target.handle.getCanonicalMarkdown();
				const baseState =
					writingStateFor(base, target.controller) ?? emptyWritingState();
				const group = baseState.alternatives.find((g) => g.id === groupId);
				if (!group) return;
				shown = {
					documentId: target.documentId,
					head: target.controller.getHeadNodeId(),
					showing: base,
					state: baseState,
					groupId,
					startId: group.activeId,
					shownId: group.activeId,
					base,
					baseState,
					article: null,
				};
			}
			const choice = choosing(
				shown.baseState,
				candidateId,
				groupId,
				shown.base,
			);
			if (!choice) return;
			target.handle.seed(
				shown.base.slice(0, choice.from) +
					choice.text +
					shown.base.slice(choice.to),
				{ programmatic: true },
			);
			const next: Preview = {
				...shown,
				groupId,
				shownId: candidateId,
				article: null,
				showing: target.handle.getCanonicalMarkdown(),
				state: choice.state,
			};
			setPreview(next);
			previewRef.current = next;
			const group = next.baseState.alternatives.find((g) => g.id === groupId);
			const wording = group?.candidates.find((c) => c.id === candidateId)?.text;
			if (!group || !wording) return;
			void articleFix(next.base, group.location, wording).then((article) => {
				const current = previewRef.current;
				if (
					!article ||
					!current ||
					current.shownId !== candidateId ||
					current.base !== next.base ||
					!isOnScreen(current)
				)
					return;
				const fixed = choosing(
					current.baseState,
					candidateId,
					groupId,
					current.base,
					article,
				);
				if (!fixed) return;
				target.handle.seed(
					current.base.slice(0, fixed.from) +
						fixed.text +
						current.base.slice(fixed.to),
					{ programmatic: true },
				);
				const withArticle: Preview = {
					...current,
					article,
					showing: target.handle.getCanonicalMarkdown(),
					state: fixed.state,
				};
				setPreview(withArticle);
				previewRef.current = withArticle;
			});
		},
		[resolve, isOnScreen],
	);

	const add = useCallback(
		async (text: string, scope: Scope, range: Range) => {
			const placeIn = follow(range);
			await keep();
			const target = resolveRef.current();
			if (!target) return;
			target.controller.flush();
			const markdown = target.handle.getCanonicalMarkdown();
			const place = placeIn(markdown);
			if (!place) {
				toast(PASSAGE_CHANGED, "info");
				return;
			}
			const state = stateOn(markdown, target.controller);
			const next = adding(
				state,
				text,
				"human",
				scope,
				place.from,
				place.to,
				markdown,
				() => crypto.randomUUID(),
			);
			if (!next) {
				toast("This passage overlaps another one that has wordings.", "info");
				return;
			}
			if (next !== state) commit(next);
			const opened = targetsRef.current;
			const before = opened?.made.ranges[scope];
			if (!opened || !before || before.from === place.from) return;
			const { words } = followThroughBlocks(opened.markdown, markdown);
			const moved = (old?: Range) => (old && words(old)) ?? undefined;
			const { word, sentence, paragraph } = opened.made.ranges;
			const made: AlternativeTargets = {
				ranges: {
					word: moved(word),
					sentence: moved(sentence),
					paragraph: moved(paragraph),
					[scope]: place,
				},
				initial: scope,
			};
			targetsRef.current = { made, markdown };
			setTargets(made);
		},
		[follow, keep, stateOn, commit],
	);

	/**
	 * Add the AI's wordings for `range` as one history node, only while the
	 * draft is still `base`, the text they were suggested for. True when the
	 * passage has them, added now or before.
	 */
	const addSuggested = useCallback(
		(texts: readonly string[], scope: Scope, range: Range, base: string) => {
			const target = resolve();
			if (!target) return false;
			target.controller.flush();
			const markdown = target.handle.getCanonicalMarkdown();
			if (markdown !== base) {
				toast("The draft changed in the meantime. Try again.", "info");
				return false;
			}
			const state = stateOn(markdown, target.controller);
			const next = addingAll(
				state,
				texts,
				"ai",
				scope,
				range.from,
				range.to,
				markdown,
				() => crypto.randomUUID(),
			);
			if (!next) {
				toast("This passage overlaps another one that has wordings.", "info");
				return false;
			}
			if (next !== state) commit(next);
			return true;
		},
		[resolve, stateOn, commit],
	);

	const remove = useCallback(
		async (candidateId: string, groupId: string) => {
			await keep();
			const target = resolveRef.current();
			if (!target) return;
			const markdown = target.handle.getCanonicalMarkdown();
			const state = stateOn(markdown, target.controller);
			const next = removing(state, candidateId, groupId);
			if (next) commit(next);
		},
		[keep, stateOn, commit],
	);

	const close = useCallback(() => {
		void keep();
		setTargets(null);
	}, [keep]);

	// Back in the text: the wording on show is the one the writer chose.
	useEffect(() => {
		if (!preview) return;
		const root = resolve()?.handle.getRootElement();
		if (!root) return;
		const onFocus = () => void keep();
		root.addEventListener("focusin", onFocus);
		return () => root.removeEventListener("focusin", onFocus);
	}, [preview, resolve, keep]);

	return {
		targets,
		previewShownId: preview?.shownId ?? null,
		writing,
		open,
		openAt,
		follow,
		close,
		add,
		addSuggested,
		show,
		keep,
		restore,
		remove,
	};
}

export type AlternativesController = ReturnType<typeof useAlternatives>;
