import { normalizeMarkdown } from "@/lib/markdown";

import { getTabId } from "./tab-identity";

const DRAFT_PREFIX = "recto:draft:";
const KEPT_SLOT_PREFIX = "kept-";
const LEGACY_HANDLED_PREFIX = "recto:legacy-draft:";
const LEGACY_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

const strandedInOwnSlot = new Map<string, RecoverableDraft>();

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
};

export type RecoverableDraft = DraftRecord & { projectionId: string };

type RecoverableDrafts = {
	current: RecoverableDraft | null;
	kept: RecoverableDraft[];
};

type StoredDraft = { key: string; draft: RecoverableDraft };

export function readItem(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

export function writeItem(key: string, value: string): boolean {
	try {
		localStorage.setItem(key, value);
		return true;
	} catch {
		return false;
	}
}

export function removeItem(key: string): void {
	try {
		localStorage.removeItem(key);
	} catch {
		return;
	}
}

function slotKey(documentId: string, slot: string): string {
	return `${DRAFT_PREFIX}${documentId}:${slot}`;
}

function ownKey(documentId: string): string {
	return slotKey(documentId, getTabId());
}

function keptKey(documentId: string, projectionId: string): string {
	return slotKey(documentId, KEPT_SLOT_PREFIX + projectionId);
}

function legacyKey(documentId: string): string {
	return DRAFT_PREFIX + documentId;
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
	};
	const own = ownKey(documentId);
	const stranded = strandedInOwnSlot.get(own);
	if (stranded && !keepDraftAside(documentId, stranded)) return false;
	return writeItem(own, JSON.stringify(record));
}

/** Read this tab's stored draft if present. */
export function loadDraft(documentId: string): DraftRecord | null {
	const own = ownKey(documentId);
	return strandedInOwnSlot.has(own) ? null : readDraft(own);
}

/** Clear this tab's draft after successful sync. */
export function clearDraft(documentId: string): void {
	const own = ownKey(documentId);
	if (!strandedInOwnSlot.has(own)) removeItem(own);
}

function moveDraft(from: string, to: string, draft: RecoverableDraft): boolean {
	const value = JSON.stringify(draft);
	if (from === to) return writeItem(to, value);
	if (writeItem(to, value)) {
		removeItem(from);
		return true;
	}
	const original = readItem(from);
	removeItem(from);
	if (writeItem(to, value)) return true;
	if (original !== null) writeItem(from, original);
	return false;
}

export function keepDraftAside(
	documentId: string,
	draft: RecoverableDraft,
): boolean {
	const own = ownKey(documentId);
	const kept = moveDraft(own, keptKey(documentId, draft.projectionId), draft);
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
	const legacy = legacyKey(documentId);
	for (const { key, draft } of storedDrafts(documentId)) {
		if (draft.projectionId !== projectionId) continue;
		if (key === legacy) markLegacyHandled(documentId, projectionId);
		else removeItem(key);
	}
}

export function storageKeys(): string[] {
	try {
		return Array.from({ length: localStorage.length }, (_, index) =>
			localStorage.key(index),
		).filter((key) => key !== null);
	} catch {
		return [];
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

function findRecoverable(
	documentId: string,
	liveTabs: ReadonlySet<string> | null,
): StoredDraft[] {
	reviewLegacyDraft(documentId, storedDrafts(documentId));
	const own = ownKey(documentId);
	const legacy = legacyKey(documentId);
	const slotPrefix = slotKey(documentId, "");
	return storedDrafts(documentId)
		.filter(({ key, draft }) => {
			if (key === own) return true;
			if (key === legacy) {
				return !isLegacyHandled(documentId, draft.projectionId);
			}
			const slot = key.slice(slotPrefix.length);
			if (slot.startsWith(KEPT_SLOT_PREFIX)) return true;
			return liveTabs !== null && !liveTabs.has(slot);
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
	liveTabs: ReadonlySet<string> | null,
	hasNewerInput: boolean,
): RecoverableDrafts {
	const own = ownKey(documentId);
	const legacy = legacyKey(documentId);
	const keptPrefix = slotKey(documentId, KEPT_SLOT_PREFIX);
	strandedInOwnSlot.delete(own);
	const candidates = findRecoverable(documentId, liveTabs);
	const place = ({ key, draft }: StoredDraft, to: string) => {
		if (key === legacy) {
			if (writeItem(to, JSON.stringify(draft))) {
				markLegacyHandled(documentId, draft.projectionId);
			}
		} else if (key === own && to !== own) {
			keepDraftAside(documentId, draft);
		} else {
			moveDraft(key, to, draft);
		}
	};
	const currentEntry = hasNewerInput
		? undefined
		: candidates.find(({ key }) => !key.startsWith(keptPrefix));
	const kept: RecoverableDraft[] = [];
	for (const entry of candidates) {
		if (entry === currentEntry) continue;
		const { key, draft } = entry;
		if (draft.projectionId === currentEntry?.draft.projectionId) {
			if (key !== legacy) removeItem(key);
			continue;
		}
		place(entry, keptKey(documentId, draft.projectionId));
		kept.push(draft);
	}
	if (currentEntry) place(currentEntry, own);
	return { current: currentEntry?.draft ?? null, kept };
}

/** A fresh identity for a unit of unsaved work (S2). */
export function newProjectionId(): string {
	return crypto.randomUUID();
}
