import type { TextSnapshot } from "@/lib/editor/text-snapshot";
import {
	claimDrafts,
	clearDraft,
	type DraftRecord,
	newProjectionId,
	type RecoverableDraft,
	releaseKeptDraft,
	saveDraft,
	takeRecoverableDrafts,
} from "@/lib/sync/draft-buffer";
import { canDetectLiveTabs, releaseItem } from "@/lib/sync/tab-identity";
import { toast } from "@/lib/ui/toast";

import { mergeBranch } from "./merge";

export type SuggestionBase = NonNullable<DraftRecord["suggestedOn"]>;

export type ServerText = {
	markdown: string;
	baseNodeId: string;
	baseMarkdown: string;
};

export type OpenedSuggestions = ServerText & {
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
		const { sentMarkdown } = suggestedOn;
		const isStored = saveDraft(this.scope, markdown, newProjectionId(), {
			kind: "draft",
			asTyped: !text.isSerialized,
			suggestedOn: {
				...suggestedOn,
				sentMarkdown: sentMarkdown === markdown ? undefined : sentMarkdown,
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
	let isCancelled = false;
	const take = (claimed: ReadonlyMap<string, string> | null) => {
		if (isCancelled) {
			for (const key of claimed?.keys() ?? []) releaseItem(key);
			return;
		}
		const { current, kept } = takeRecoverableDrafts(scope, claimed, false);
		const unstored = unstoredDrafts.get(scope);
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

function changeOnto(server: ServerText, shown: string, draft: DraftRecord) {
	const base = draft.suggestedOn;
	const hasSentTextLanded = base?.sentMarkdown === server.markdown;
	return mergeBranch(
		base && !hasSentTextLanded ? base.markdown : server.markdown,
		shown,
		draft.markdown,
	);
}

export function openSuggestions(
	server: ServerText,
	drafts: RecoverableDraft[],
): OpenedSuggestions {
	const opened: OpenedSuggestions = {
		...server,
		unsentMarkdown: null,
		coversSavedText: false,
		takenIds: [],
	};
	let shown = server.markdown;
	for (const [index, draft] of drafts.entries()) {
		const { markdown, conflicts } = changeOnto(server, shown, draft);
		if (conflicts.length > 0) {
			if (index > 0) continue;
			opened.coversSavedText = true;
			opened.baseNodeId = draft.suggestedOn?.nodeId ?? server.baseNodeId;
			opened.baseMarkdown = draft.suggestedOn?.markdown ?? server.baseMarkdown;
		}
		shown = markdown;
		opened.takenIds.push(draft.projectionId);
	}
	if (shown !== server.markdown) opened.unsentMarkdown = shown;
	return opened;
}
