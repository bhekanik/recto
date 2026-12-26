import { normalizeMarkdown } from "@/lib/markdown";

import {
	claimItems,
	dropItem,
	getTabId,
	holdsItem,
	KEPT_SLOT_PREFIX,
	ownSlot,
	readItem,
	releaseItem,
	removeItem,
	storageKeys,
	writeItem,
} from "./tab-identity";

const DRAFT_PREFIX = "recto:draft:";
const LEGACY_HANDLED_PREFIX = "recto:legacy-draft:";
const LEGACY_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

const strandedInOwnSlot = new Map<string, RecoverableDraft>();

/** The key that still holds this tab's draft when its own slot has no room. */
const adoptedInPlace = new Map<string, { key: string; projectionId: string }>();

/**
 * What a unit of unsaved work IS. The three are not interchangeable: matching
 * content proves a `draft` was reverted, a `commit` is a node the server must
 * separately confirm, and a `pointer` move changes no text at all, so nothing
 * about the body can speak for it. Declared once — eight places have to agree
 * on it, and they are spread across storage, both hooks and the workspace.
 */
export type ProjectionKind = "draft" | "commit" | "pointer";

export type DraftLineage = {
	baseNodeIds: string[];
	serverHeadNodeIds: string[];
};

export type SuggestionBase = {
	nodeId: string;
	markdown: string;
	/** The text the unsent changes started from, when it is not the node's own. */
	startedFrom?: string;
	/** Every save with no answer yet, as a patch of `markdown`. Any may be on the server. */
	sent?: { nodeId: string; patch: string }[];
};

export type DraftRecord = Partial<DraftLineage> & {
	markdown: string;
	asTyped?: boolean;
	updatedAt: number;
	/**
	 * Identifies the unsaved work this record holds. An acknowledgement may only
	 * retire a draft whose id it names: text equality cannot tell "the write I
	 * sent came back" from "someone else's write happened to carry the same
	 * words", and a stale host acknowledging an old commit would otherwise clear
	 * a draft written after it.
	 */
	projectionId?: string;
	/**
	 * What kind of unsaved work this record holds. Without it a pending
	 * POINTER move looked like plain markdown on reload, and recovery deleted
	 * it the moment the body matched the server — losing an undo the server
	 * had never accepted.
	 */
	projectionKind?: ProjectionKind;
	/** For pointer work: the node the move was trying to reach. */
	pointerNodeId?: string;
	suggestedOn?: SuggestionBase;
};

export type RecoverableDraft = DraftRecord & { projectionId: string };

type RecoverableDrafts = {
	current: RecoverableDraft | null;
	kept: RecoverableDraft[];
};

type StoredDraft = { key: string; draft: RecoverableDraft };

function slotKey(documentId: string, slot: string): string {
	return `${DRAFT_PREFIX}${documentId}:${slot}`;
}

function ownKey(documentId: string): string {
	return ownSlot(slotKey(documentId, ""));
}

function keptKey(documentId: string, projectionId: string): string {
	return slotKey(documentId, KEPT_SLOT_PREFIX + projectionId);
}

function legacyKey(documentId: string): string {
	return DRAFT_PREFIX + documentId;
}

/**
 * Give up a key whose draft is stored elsewhere or no longer needed. The key
 * from before each tab had its own slot stays for a while, marked as handled.
 */
function leaveKey(documentId: string, key: string, projectionId: string): void {
	if (key !== legacyKey(documentId)) {
		removeItem(key);
		return;
	}
	markLegacyHandled(documentId, projectionId);
	if (isLegacyHandled(documentId, projectionId)) dropItem(key);
}

function markLegacyHandled(documentId: string, projectionId: string): void {
	writeItem(LEGACY_HANDLED_PREFIX + documentId, projectionId);
}

function isLegacyHandled(documentId: string, projectionId: string): boolean {
	return readItem(LEGACY_HANDLED_PREFIX + documentId) === projectionId;
}

function readDraft(key: string): DraftRecord | null {
	const raw = readItem(key);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as DraftRecord | null;
		return typeof parsed?.markdown === "string" ? parsed : null;
	} catch {
		return null;
	}
}

/** Persist a local draft copy for crash/offline recovery. */
export function saveDraft(
	documentId: string,
	markdown: string,
	projectionId?: string,
	projection?: Partial<DraftLineage> & {
		kind: ProjectionKind;
		pointerNodeId?: string;
		asTyped?: boolean;
		suggestedOn?: SuggestionBase;
	},
): boolean {
	const record: DraftRecord = {
		markdown,
		asTyped: projection?.asTyped,
		updatedAt: Date.now(),
		projectionId,
		projectionKind: projection?.kind,
		pointerNodeId: projection?.pointerNodeId,
		baseNodeIds: projection?.baseNodeIds,
		serverHeadNodeIds: projection?.serverHeadNodeIds,
		suggestedOn: projection?.suggestedOn,
	};
	const own = ownKey(documentId);
	const stranded = strandedInOwnSlot.get(own);
	if (stranded && !keepDraftAside(documentId, stranded)) return false;
	const value = JSON.stringify(record);
	const adopted = adoptedInPlace.get(own)?.key;
	if (!writeItem(own, value)) {
		if (adopted === undefined || adopted === legacyKey(documentId))
			return false;
		return writeItem(adopted, value);
	}
	dropAdopted(documentId, own);
	return true;
}

function dropAdopted(documentId: string, own: string): void {
	const adopted = adoptedInPlace.get(own);
	if (adopted === undefined) return;
	adoptedInPlace.delete(own);
	leaveKey(documentId, adopted.key, adopted.projectionId);
}

/** Read this tab's stored draft if present. */
export function loadDraft(documentId: string): DraftRecord | null {
	const own = ownKey(documentId);
	if (strandedInOwnSlot.has(own)) return null;
	const draft = readDraft(adoptedInPlace.get(own)?.key ?? own);
	return draft && { ...draft, projectionId: projectionIdOf(draft) };
}

/** Whether this tab holds text that the server has not confirmed. */
export function hasDraftInThisTab(): boolean {
	const ownSuffix = `:${getTabId()}`;
	return storageKeys().some(
		(key) =>
			key.startsWith(DRAFT_PREFIX) &&
			key.endsWith(ownSuffix) &&
			readDraft(key) !== null,
	);
}

/** Clear this tab's draft after successful sync. */
export function clearDraft(documentId: string): void {
	const own = ownKey(documentId);
	dropAdopted(documentId, own);
	if (!strandedInOwnSlot.has(own)) removeItem(own);
}

function moveDraft(
	documentId: string,
	from: string,
	to: string,
	draft: RecoverableDraft,
): boolean {
	const value = JSON.stringify(draft);
	if (from === to) return writeItem(to, value);
	if (!writeItem(to, value)) return false;
	leaveKey(documentId, from, draft.projectionId);
	return true;
}

export function keepDraftAside(
	documentId: string,
	draft: RecoverableDraft,
): boolean {
	const own = ownKey(documentId);
	const aside = keptKey(documentId, draft.projectionId);
	const adopted = adoptedInPlace.get(own);
	if (adopted !== undefined) {
		adoptedInPlace.delete(own);
		moveDraft(documentId, adopted.key, aside, draft);
		return true;
	}
	const kept = moveDraft(documentId, own, aside, draft);
	if (kept) strandedInOwnSlot.delete(own);
	else strandedInOwnSlot.set(own, draft);
	return kept;
}

export function releaseKeptDraft(
	documentId: string,
	projectionId: string,
): void {
	const own = ownKey(documentId);
	if (strandedInOwnSlot.get(own)?.projectionId === projectionId) {
		strandedInOwnSlot.delete(own);
	}
	const ours = new Set([
		own,
		legacyKey(documentId),
		keptKey(documentId, projectionId),
	]);
	for (const { key, draft } of storedDrafts(documentId)) {
		if (draft.projectionId !== projectionId) continue;
		if (ours.has(key) || holdsItem(key)) {
			leaveKey(documentId, key, projectionId);
		}
	}
}

function projectionIdOf({ projectionId, updatedAt }: DraftRecord): string {
	return projectionId ?? `undated-${updatedAt}`;
}

function storedDrafts(documentId: string): StoredDraft[] {
	const legacy = legacyKey(documentId);
	const slotPrefix = slotKey(documentId, "");
	return storageKeys()
		.filter((key) => key === legacy || key.startsWith(slotPrefix))
		.flatMap((key) => {
			const draft = readDraft(key);
			return draft
				? [{ key, draft: { ...draft, projectionId: projectionIdOf(draft) } }]
				: [];
		});
}

function reviewLegacyDraft(documentId: string, stored: StoredDraft[]): void {
	const legacy = stored.find(({ key }) => key === legacyKey(documentId));
	if (!legacy) {
		removeItem(LEGACY_HANDLED_PREFIX + documentId);
		return;
	}
	const { projectionId, updatedAt } = legacy.draft;
	const hasCopy = stored.some(
		({ key, draft }) =>
			key !== legacy.key && draft.projectionId === projectionId,
	);
	if (hasCopy) markLegacyHandled(documentId, projectionId);
	if (!isLegacyHandled(documentId, projectionId)) return;
	if (Date.now() - updatedAt < LEGACY_RETENTION_MS) return;
	removeItem(legacy.key);
	removeItem(LEGACY_HANDLED_PREFIX + documentId);
}

function isStillClaimed(
	claimedItems: ReadonlyMap<string, string> | null,
	key: string,
): boolean {
	const value = claimedItems?.get(key);
	return value !== undefined && readItem(key) === value;
}

function findRecoverable(
	documentId: string,
	claimedItems: ReadonlyMap<string, string> | null,
): StoredDraft[] {
	reviewLegacyDraft(documentId, storedDrafts(documentId));
	const own = ownKey(documentId);
	const legacy = legacyKey(documentId);
	const slotPrefix = slotKey(documentId, "");
	return storedDrafts(documentId)
		.filter(({ key, draft }) => {
			if (key === own || key === adoptedInPlace.get(own)?.key) return true;
			if (key === legacy) {
				if (isLegacyHandled(documentId, draft.projectionId)) return false;
				return claimedItems === null || isStillClaimed(claimedItems, key);
			}
			const slot = key.slice(slotPrefix.length);
			if (slot.startsWith(KEPT_SLOT_PREFIX)) return true;
			return isStillClaimed(claimedItems, key);
		})
		.map(({ key, draft: { asTyped, ...draft } }) => ({
			key,
			draft: asTyped
				? { ...draft, markdown: normalizeMarkdown(draft.markdown) }
				: draft,
		}))
		.sort((a, b) => {
			if (a.key === own) return -1;
			if (b.key === own) return 1;
			return b.draft.updatedAt - a.draft.updatedAt;
		});
}

export function takeRecoverableDrafts(
	documentId: string,
	claimedItems: ReadonlyMap<string, string> | null,
	hasNewerInput: boolean,
): RecoverableDrafts {
	const own = ownKey(documentId);
	const keptPrefix = slotKey(documentId, KEPT_SLOT_PREFIX);
	strandedInOwnSlot.delete(own);
	const candidates = findRecoverable(documentId, claimedItems);
	const place = ({ key, draft }: StoredDraft, to: string) => {
		if (key === own && to !== own) keepDraftAside(documentId, draft);
		else moveDraft(documentId, key, to, draft);
	};
	const currentEntry = hasNewerInput
		? undefined
		: candidates.find(({ key }) => !key.startsWith(keptPrefix));
	const kept: RecoverableDraft[] = [];
	for (const entry of candidates) {
		if (entry === currentEntry) continue;
		const { key, draft } = entry;
		if (draft.projectionId === currentEntry?.draft.projectionId) {
			leaveKey(documentId, key, draft.projectionId);
			continue;
		}
		place(entry, keptKey(documentId, draft.projectionId));
		kept.push(draft);
	}
	adoptedInPlace.delete(own);
	if (currentEntry) {
		const { key, draft } = currentEntry;
		if (key === own) place(currentEntry, own);
		else if (!moveDraft(documentId, key, own, draft)) {
			adoptedInPlace.set(own, { key, projectionId: draft.projectionId });
		}
	}
	const taken = new Set(candidates.map(({ key }) => key));
	for (const key of claimedItems?.keys() ?? []) {
		if (key === own || !taken.has(key)) releaseItem(key);
	}
	return { current: currentEntry?.draft ?? null, kept };
}

/** Claim the stored drafts this tab may take, for `takeRecoverableDrafts`. */
export function claimDrafts(
	documentId: string,
): Promise<ReadonlyMap<string, string> | null> {
	return claimItems(slotKey(documentId, ""), legacyKey(documentId));
}

/** A fresh identity for a unit of unsaved work (S2). */
export function newProjectionId(): string {
	return crypto.randomUUID();
}
