"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { EDIT_FIRST } from "@/lib/ai/held-text";
import { type EditorHandle, SELECTION_NOT_FOUND } from "@/lib/editor/handle";
import type { HistoryController } from "@/lib/history/use-document-history";
import { insideBlock, insideMarks } from "@/lib/markdown/cut-marks";
import { shownWording } from "@/lib/markdown/splice";
import type { Mode } from "@/lib/modes/types";
import { textEdits } from "@/lib/review/merge";
import { toast } from "@/lib/ui/toast";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import {
	adding,
	addingAll,
	choosing,
	removing,
	withoutNewTargets,
} from "./edits";
import { followThroughBlocks, isSamePassage } from "./follow";
import {
	type AlternativeGroup,
	emptyWritingState,
	followWritingState,
	mapWritingState,
	validateWritingState,
	type WritingState,
	writingStateFor,
} from "./state";
import {
	type AlternativeTargets,
	alternativeTargets,
	articleFix,
	type Range,
	rangesOf,
	type Scope,
	sentenceAt,
} from "./targets";

type Deps = {
	registry: DocumentModelRegistry;
	activeDocId: Id<"documents"> | null;
	activePaneId: string | null;
	activeMode: Mode;
	getController: () => HistoryController | null;
};

const PASSAGE_CHANGED = "The passage changed. Select it again.";
const ONE_PARAGRAPH = "Select words in one paragraph to compare.";
const BREAKS_FORMATTING =
	"This wording would break the formatting around it, so it was not used.";
const ADDS_A_TARGET =
	"A wording that added or changed a link, an image, a note or HTML was left out.";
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

type Shown = Range & {
	markdown: string;
	original: string;
	words: Map<string, string>;
};

function groupIn(state: WritingState, groupId: string) {
	return state.alternatives.find((group) => group.id === groupId);
}

function isAt(
	{ detached, location, length }: AlternativeGroup,
	{ from, to }: Range,
): boolean {
	return !detached && location === from && location + length === to;
}

function rangeOf({ location, length }: AlternativeGroup): Range {
	return { from: location, to: location + length };
}

function withGroup(
	state: WritingState,
	group: AlternativeGroup,
	chosenId: string,
): { state: WritingState; chosenId: string } | null {
	const now = groupIn(state, group.id);
	const others = state.alternatives.filter(({ id }) => id !== group.id);
	const isTaken = others.some(
		({ detached, location, length }) =>
			!detached &&
			location < group.location + group.length &&
			group.location < location + length,
	);
	if (!now || isTaken) return null;
	const candidates = now.candidates.map(
		(candidate) =>
			group.candidates.find(({ id }) => id === candidate.id) ?? candidate,
	);
	const idIn = (wantedId: string) => {
		const wanted = group.candidates.find(({ id }) => id === wantedId);
		const same =
			candidates.find(({ id }) => id === wantedId) ??
			candidates.find(({ text }) => text === wanted?.text);
		if (!same && wanted) candidates.push(wanted);
		return same?.id ?? wantedId;
	};
	const placed = { ...group, activeId: idIn(group.activeId), candidates };
	return {
		chosenId: idIn(chosenId),
		state: { ...state, alternatives: [...others, placed] },
	};
}

function followEdits(
	state: WritingState,
	before: string,
	after: string,
): WritingState {
	let next = state;
	let markdown = before;
	for (const edit of textEdits(before, after).reverse()) {
		markdown =
			markdown.slice(0, edit.from) + edit.insert + markdown.slice(edit.to);
		next = mapWritingState(next, edit, markdown);
	}
	return next;
}

function previewIn(
	shown: Preview,
	markdown: string,
	state: WritingState,
): {
	state: WritingState;
	chosenId: string;
	article: Article | undefined;
} | null {
	const start = groupIn(shown.baseState, shown.groupId);
	const now = groupIn(state, shown.groupId);
	if (!start || !now) return null;
	const passage = rangeOf(start);
	const isInPlace = !now.detached && now.activeId === shown.startId;
	const place = isInPlace
		? rangeOf(now)
		: followThroughBlocks(shown.base, markdown).words(passage);
	if (!place || !isSamePassage(shown.base, passage, markdown, place))
		return null;
	const placed = withGroup(
		state,
		{ ...start, location: place.from, length: start.length },
		shown.shownId,
	);
	if (!placed) return null;
	const { article } = shown;
	const shift = place.from - passage.from;
	const isSameArticle =
		article !== null &&
		markdown.slice(Math.max(0, article.from + shift), place.from) ===
			shown.base.slice(article.from, passage.from);
	return {
		...placed,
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
	const [revision, setRevision] = useState(0);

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
		if (previewRef.current) return previewRef.current.state;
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
		const { alternatives } = writing();
		const inside = (range: Range) => {
			const block = insideBlock(markdown, range);
			return block && insideMarks(markdown, block);
		};
		const wordsIn = (range: Range, scope?: string) => {
			if (
				activeMode !== "rich" ||
				alternatives.some((group) => isAt(group, range))
			)
				return range;
			const words = inside(range);
			if (!words) return undefined;
			const saved = alternatives.find((group) => {
				if (group.detached) return false;
				const place = rangeOf(group);
				if (scope === "word" && group.scope === "word")
					return place.from <= words.from && words.to <= place.to;
				const { from, to } = inside(place) ?? place;
				return from === words.from && to === words.to;
			});
			return saved ? rangeOf(saved) : words;
		};
		const isCaret = selection?.from === selection?.to;
		const selected = isCaret ? selection : selection && wordsIn(selection);
		if (selection && !selected) {
			toast(ONE_PARAGRAPH, "info");
			return null;
		}
		const found = selected && alternativeTargets(markdown, selected);
		const { word, sentence, paragraph } = found?.ranges ?? {};
		const afterMark = selected && sentenceAt(markdown, selected.from + 1);
		const ranges = rangesOf({
			word: word && wordsIn(word, "word"),
			sentence:
				(sentence && wordsIn(sentence, "sentence")) ??
				(afterMark ? wordsIn(afterMark, "sentence") : undefined),
			paragraph: paragraph && wordsIn(paragraph, "paragraph"),
		});
		const scopes = ["word", "sentence", "paragraph"] as const;
		const initial = scopes.find((scope) => ranges[scope]);
		const next = found &&
			initial && {
				ranges,
				initial: ranges[found.initial] ? found.initial : initial,
			};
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
	}, [resolve, writing, activeMode]);

	/** Open the panel on a passage the Lab pointed at, not the caret's. */
	const openAt = useCallback(
		(range: Range, scope: Scope) => {
			const made = { ranges: { [scope]: range }, initial: scope };
			const markdown = resolve()?.handle.getCanonicalMarkdown();
			targetsRef.current = markdown === undefined ? null : { made, markdown };
			setTargets(made);
			resolve()?.handle.showRange?.(range.from, range.from);
		},
		[resolve],
	);

	/** Bring the passage into view, for a panel that covers part of the draft. */
	const showPassage = useCallback(() => {
		const range = targets?.ranges[targets.initial];
		if (range) resolve()?.handle.showRange?.(range.from, range.from);
	}, [targets, resolve]);

	const follow = useCallback(
		(range: Range): ((markdown: string) => Range | null) => {
			const isHere = (group: AlternativeGroup) => isAt(group, range);
			const group =
				writing().alternatives.find(isHere) ??
				previewRef.current?.baseState.alternatives.find(isHere);
			const opened = targetsRef.current;
			const isTarget =
				opened &&
				Object.values(opened.made.ranges).some(
					({ from, to }) => from === range.from && to === range.to,
				);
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
		const nodeId = target.controller.commitWriting(JSON.stringify(valid), text);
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

	const moveTargetsTo = useCallback(
		(scope: Scope, place: Range, markdown: string) => {
			const opened = targetsRef.current;
			if (!opened?.made.ranges[scope]) return;
			const { words } = followThroughBlocks(opened.markdown, markdown);
			const moved = (old?: Range) => old && words(old);
			const { word, sentence, paragraph } = opened.made.ranges;
			const made: AlternativeTargets = {
				ranges: rangesOf({
					word: moved(word),
					sentence: moved(sentence),
					paragraph: moved(paragraph),
					[scope]: place,
				}),
				initial: opened.made.initial,
			};
			targetsRef.current = { made, markdown };
			setTargets(made);
		},
		[],
	);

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
					place.chosenId,
					shown.groupId,
					text,
					place.article,
				);
			return choice || null;
		};
		const record = (state: WritingState, text: string, draft?: string) => {
			commit(state, draft);
			const now = groupIn(state, group.id);
			const opened = targetsRef.current?.made.ranges[group.scope];
			if (!now || opened?.from !== group.location) return;
			const place = { from: now.location, to: now.location + now.length };
			moveTargetsTo(group.scope, place, text);
		};
		const chosen = chosenIn(markdown);
		if (chosen) {
			record(chosen.state, chosen.markdown, chosen.markdown);
			return;
		}
		if (!isShown && under === shown.base) {
			const typedOver = followEdits(shown.state, shown.showing, live);
			const onShow = groupIn(shown.state, shown.groupId);
			const followed = groupIn(typedOver, shown.groupId);
			const place =
				onShow &&
				(followed && !followed.detached
					? rangeOf(followed)
					: followThroughBlocks(shown.showing, live).words(rangeOf(onShow)));
			const written = onShow?.candidates.find(
				({ id }) => id === shown.shownId,
			)?.text;
			const newer = chosenIn(under);
			const state = newer
				? followEdits(newer.state, newer.markdown, live)
				: writingStateFor(live, controller);
			const isAttached = followed !== undefined && !followed.detached;
			const isOnly = (text: string) =>
				!!written && text.indexOf(written) === text.lastIndexOf(written);
			const isSure =
				place &&
				live.slice(place.from, place.to) === written &&
				isSamePassage(shown.showing, rangeOf(onShow), live, place) &&
				(isAttached || (isOnly(shown.showing) && isOnly(live)));
			const merged =
				isSure &&
				state &&
				withGroup(
					state,
					{ ...onShow, location: place.from, length: place.to - place.from },
					shown.shownId,
				);
			if (merged) {
				record(merged.state, live);
				return;
			}
		}
		if (isShown) handle.seed(markdown ?? shown.base, { programmatic: true });
		toast(NOT_KEPT, "info");
	}, [commit, restore, moveTargetsTo]);

	const show = useCallback(
		(candidateId: string, groupId: string) => {
			const target = resolve();
			if (!target) return;
			let shown = previewRef.current;
			if (!shown || !isOnScreen(shown)) {
				target.controller.flush({ typedOnly: true });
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
			if (!choice) {
				toast(BREAKS_FORMATTING, "info");
				return;
			}
			target.handle.seed(choice.markdown, { programmatic: true });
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
				target.handle.seed(fixed.markdown, { programmatic: true });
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
			moveTargetsTo(scope, place, markdown);
		},
		[follow, keep, stateOn, commit, moveTargetsTo],
	);

	/**
	 * Add the AI's wordings for `range` as one history node, only while the
	 * draft is still `base`, the text they were suggested for, and this device
	 * holds all of it. True when the passage has them, added now or before.
	 */
	const addSuggested = useCallback(
		(texts: readonly string[], scope: Scope, range: Range, base: string) => {
			const target = resolve();
			if (!target) return false;
			target.controller.flush({ typedOnly: true });
			const markdown = target.handle.getCanonicalMarkdown();
			if (markdown !== base) {
				toast("The draft changed in the meantime. Try again.", "info");
				return false;
			}
			if (target.controller.getHeldText() !== null) {
				toast(EDIT_FIRST, "info");
				return false;
			}
			const state = stateOn(markdown, target.controller);
			const fair = withoutNewTargets(state, texts, scope, range, markdown);
			if (fair.length < texts.length) toast(ADDS_A_TARGET, "info");
			if (fair.length === 0) return false;
			const next = addingAll(
				state,
				fair,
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
		targetsRef.current = null;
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

	const shownRef = useRef<Shown>(null);
	const shownAs = useCallback(
		(
			text: string,
			group: Pick<AlternativeGroup, "id" | "location" | "length"> &
				Partial<Pick<AlternativeGroup, "candidates">>,
		): string => {
			const handle = activeMode === "rich" && resolve()?.handle;
			if (!handle) return text;
			const shown = previewRef.current;
			const start =
				shown?.groupId === group.id
					? groupIn(shown.baseState, group.id)
					: undefined;
			const markdown =
				shown && start ? shown.base : handle.getCanonicalMarkdown();
			const { location: from, length } = start ?? group;
			const to = from + length;
			const original = group.candidates?.[0]?.text ?? markdown.slice(from, to);
			const known = shownRef.current;
			const isKnown =
				known?.markdown === markdown &&
				known.original === original &&
				known.from === from &&
				known.to === to;
			const words = isKnown ? known.words : new Map<string, string>();
			if (!isKnown) shownRef.current = { markdown, original, from, to, words };
			const visible =
				words.get(text) ?? shownWording(markdown, { from, to }, text, original);
			words.set(text, visible);
			return visible;
		},
		[activeMode, resolve],
	);

	return {
		targets,
		revision,
		previewGroupId: preview?.groupId ?? null,
		previewShownId: preview?.shownId ?? null,
		writing,
		shownAs,
		open,
		openAt,
		showPassage,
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
