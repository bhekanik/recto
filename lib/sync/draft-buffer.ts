import { normalizeMarkdown } from "@/lib/markdown";

import { getTabId } from "./tab-identity";

const DRAFT_PREFIX = "recto:draft:";
const KEPT_SLOT_PREFIX = "kept-";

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

function readItem(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function writeItem(key: string, value: string): boolean {
	try {
		localStorage.setItem(key, value);
		return true;
	} catch {
		return false;
	}
}

function removeItem(key: string): void {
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
	return writeItem(ownKey(documentId), JSON.stringify(record));
}

/** Read this tab's stored draft if present. */
export function loadDraft(documentId: string): DraftRecord | null {
	return readDraft(ownKey(documentId));
}

/** Clear this tab's draft after successful sync. */
export function clearDraft(documentId: string): void {
	removeItem(ownKey(documentId));
}

function moveDraft(from: string, to: string, draft: RecoverableDraft): void {
	const value = JSON.stringify(draft);
	if (from === to) {
		writeItem(to, value);
		return;
	}
	if (writeItem(to, value)) {
		removeItem(from);
		return;
	}
	const original = readItem(from);
	removeItem(from);
	if (!writeItem(to, value) && original !== null) writeItem(from, original);
}

export function keepDraftAside(
	documentId: string,
	draft: RecoverableDraft,
): void {
	moveDraft(ownKey(documentId), keptKey(documentId, draft.projectionId), draft);
}

export function releaseKeptDraft(
	documentId: string,
	projectionId: string,
): void {
	removeItem(keptKey(documentId, projectionId));
}

function storageKeys(): string[] {
	try {
		return Array.from({ length: localStorage.length }, (_, index) =>
			localStorage.key(index),
		).filter((key) => key !== null);
	} catch {
		return [];
	}
}

function isAbandoned(
	slot: string,
	liveTabs: ReadonlySet<string> | null,
): boolean {
	if (slot.startsWith(KEPT_SLOT_PREFIX)) return true;
	return liveTabs !== null && !liveTabs.has(slot);
}

function findAbandonedDrafts(
	documentId: string,
	liveTabs: ReadonlySet<string> | null,
): StoredDraft[] {
	const legacyKey = `${DRAFT_PREFIX}${documentId}`;
	const slotPrefix = slotKey(documentId, "");
	const own = ownKey(documentId);
	return storageKeys()
		.filter((key) => {
			if (key === own) return false;
			if (key === legacyKey) return true;
			return (
				key.startsWith(slotPrefix) &&
				isAbandoned(key.slice(slotPrefix.length), liveTabs)
			);
		})
		.flatMap((key) => {
			const draft = readDraft(key);
			return draft ? [{ key, draft: identified(draft) }] : [];
		})
		.sort((a, b) => b.draft.updatedAt - a.draft.updatedAt);
}

function identified({
	asTyped,
	markdown,
	...draft
}: DraftRecord): RecoverableDraft {
	return {
		...draft,
		markdown: asTyped ? normalizeMarkdown(markdown) : markdown,
		projectionId: draft.projectionId ?? newProjectionId(),
	};
}

export function takeRecoverableDrafts(
	documentId: string,
	liveTabs: ReadonlySet<string> | null,
	hasNewerInput: boolean,
): RecoverableDrafts {
	const own = ownKey(documentId);
	const stored = loadDraft(documentId);
	const candidates = [
		...(stored ? [{ key: own, draft: identified(stored) }] : []),
		...findAbandonedDrafts(documentId, liveTabs),
	];
	const currentEntry = hasNewerInput
		? undefined
		: candidates.find(
				({ key }) => !key.startsWith(slotKey(documentId, KEPT_SLOT_PREFIX)),
			);
	const kept: RecoverableDraft[] = [];
	for (const { key, draft } of candidates) {
		if (key === currentEntry?.key) continue;
		if (draft.projectionId === currentEntry?.draft.projectionId) {
			removeItem(key);
			continue;
		}
		moveDraft(key, keptKey(documentId, draft.projectionId), draft);
		kept.push(draft);
	}
	if (currentEntry) moveDraft(currentEntry.key, own, currentEntry.draft);
	return { current: currentEntry?.draft ?? null, kept };
}

/** A fresh identity for a unit of unsaved work (S2). */
export function newProjectionId(): string {
	return crypto.randomUUID();
}
