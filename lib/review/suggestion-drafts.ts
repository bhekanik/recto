import type { TextSnapshot } from "@/lib/editor/text-snapshot";
import {
	claimDrafts,
	clearDraft,
	keepDraftAside,
	loadDraft,
	newProjectionId,
	type RecoverableDraft,
	releaseKeptDraft,
	type SuggestionBase,
	saveDraft,
	takeRecoverableDrafts,
} from "@/lib/sync/draft-buffer";
import { canDetectLiveTabs, releaseItem } from "@/lib/sync/tab-identity";
import { toast } from "@/lib/ui/toast";

import { mergeBranch } from "./merge";

export type ServerText = {
	markdown: string;
	baseNodeId: string;
	baseMarkdown: string;
	/** The newest of the reviewer's own suggestions, when the text has any. */
	headNodeId?: string;
};

export type OpenedSuggestions = ServerText & {
	/** The text the reviewer's unsent changes are measured from. */
	startedFrom: string;
	unsentMarkdown: string | null;
	coversSavedText: boolean;
	takenIds: string[];
};

const activeBackups = new Map<string, SuggestionBackup>();
const unstoredDrafts = new Map<
	string,
	{ text: TextSnapshot; suggestedOn: SuggestionBase }
>();

function warnBeforeClose(event: BeforeUnloadEvent): void {
	event.preventDefault();
}

function dropFromMemory(scope: string): void {
	unstoredDrafts.delete(scope);
	if (unstoredDrafts.size > 0) return;
	window.removeEventListener("beforeunload", warnBeforeClose);
}

export function suggestionScope(userId: string, documentId: string): string {
	return `review:${userId}:${documentId}`;
}

export class SuggestionBackup {
	private hasWarned = false;
	private isEmpty = false;

	constructor(
		private readonly scope: string,
		private takenIds: string[],
	) {
		activeBackups.set(scope, this);
	}

	get isUnstored(): boolean {
		return unstoredDrafts.has(this.scope);
	}

	private get isReplaced(): boolean {
		return activeBackups.get(this.scope) !== this;
	}

	keep(text: TextSnapshot, suggestedOn: SuggestionBase): void {
		if (this.isReplaced) return;
		this.isEmpty = false;
		const markdown = text.isSerialized ? text.toCanonical() : text.typed;
		const { sent } = suggestedOn;
		const isStored = saveDraft(this.scope, markdown, newProjectionId(), {
			kind: "draft",
			asTyped: !text.isSerialized,
			suggestedOn: {
				...suggestedOn,
				sent: sent?.markdown === markdown ? { nodeId: sent.nodeId } : sent,
			},
		});
		if (isStored) {
			dropFromMemory(this.scope);
			return;
		}
		unstoredDrafts.set(this.scope, { text, suggestedOn });
		window.addEventListener("beforeunload", warnBeforeClose);
		if (this.hasWarned) return;
		this.hasWarned = true;
		toast(
			"This browser can't keep a backup of your unsaved text. Keep this tab open until it says Saved.",
			"error",
		);
	}

	clear(): void {
		if (this.isReplaced || this.isEmpty) return;
		this.isEmpty = true;
		dropFromMemory(this.scope);
		clearDraft(this.scope);
		for (const id of this.takenIds) releaseKeptDraft(this.scope, id);
		this.takenIds = [];
	}
}

export function recoverSuggestions(
	scope: string,
	onRecovered: (drafts: RecoverableDraft[]) => void,
): () => void {
	activeBackups.delete(scope);
	let isCancelled = false;
	const take = (claimed: ReadonlyMap<string, string> | null) => {
		if (isCancelled) {
			for (const key of claimed?.keys() ?? []) releaseItem(key);
			return;
		}
		const ownId = loadDraft(scope)?.projectionId;
		const { current, kept } = takeRecoverableDrafts(scope, claimed, false);
		const unstored = unstoredDrafts.get(scope);
		if (unstored && current && current.projectionId !== ownId) {
			keepDraftAside(scope, current);
			kept.unshift(current);
		}
		const newest = unstored
			? {
					markdown: unstored.text.toCanonical(),
					suggestedOn: unstored.suggestedOn,
					updatedAt: Date.now(),
					projectionId: newProjectionId(),
				}
			: current;
		onRecovered(newest ? [newest, ...kept] : kept);
	};
	if (canDetectLiveTabs()) void claimDrafts(scope).then(take);
	else take(null);
	return () => {
		isCancelled = true;
	};
}

function startOf(
	server: ServerText,
	{ markdown, suggestedOn }: RecoverableDraft,
): string {
	if (!suggestedOn) return server.markdown;
	const { sent, startedFrom } = suggestedOn;
	if (sent && sent.nodeId === server.headNodeId) {
		return sent.markdown ?? markdown;
	}
	return startedFrom ?? suggestedOn.markdown;
}

export function openSuggestions(
	server: ServerText,
	drafts: RecoverableDraft[],
): OpenedSuggestions {
	const opened: OpenedSuggestions = {
		...server,
		startedFrom: server.markdown,
		unsentMarkdown: null,
		coversSavedText: false,
		takenIds: [],
	};
	let shown = server.markdown;
	for (const [index, draft] of drafts.entries()) {
		const start = startOf(server, draft);
		const { markdown, conflicts } = mergeBranch(start, shown, draft.markdown);
		const isConflict = conflicts.length > 0;
		if (isConflict) {
			if (index > 0) continue;
			opened.startedFrom = start;
			opened.coversSavedText = true;
			opened.baseNodeId = draft.suggestedOn?.nodeId ?? server.baseNodeId;
			opened.baseMarkdown = draft.suggestedOn?.markdown ?? server.baseMarkdown;
		}
		shown = isConflict ? draft.markdown : markdown;
		opened.takenIds.push(draft.projectionId);
	}
	if (shown !== server.markdown) opened.unsentMarkdown = shown;
	return opened;
}
