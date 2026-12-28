import type { Id } from "@/convex/_generated/dataModel";
import { classifyRefusal } from "@/lib/sync/refusal";
import {
	claimItems,
	dropItem,
	ownSlot,
	readItem,
	releaseItem,
	removeItem,
	storageKeys,
	writeItem,
} from "@/lib/sync/tab-identity";
import { MAX_OVERFLOW_BYTES, utf8Bytes } from "./notes";

/** Long enough to batch a burst of typing, short enough to feel saved. */
const SAVE_DELAY_MS = 500;
const RECOVERY_PREFIX = "recto:overflow:";

export type OverflowStatus =
	| "loading"
	| "saved"
	| "unsaved"
	| "saving"
	| "error"
	| "conflict";

type ServerNotes = { markdown: string; revision: number };

export type SaveNotes = (args: {
	documentId: Id<"documents">;
	markdown: string;
	expectedRevision: number;
	clientMutationId: string;
}) => Promise<
	{ saved: true; revision: number } | ({ saved: false } & ServerNotes)
>;

export type NotesView = {
	text: string;
	status: OverflowStatus;
	error: string | null;
	conflict: ServerNotes | null;
};

type Recovery = {
	markdown: string;
	revision: number;
	sent?: string;
	updatedAt: number;
};

type StoredRecovery = { key: string; raw: string; recovery: Recovery };

type Entry = {
	view: NotesView;
	loaded: boolean;
	/** The server refused the notes, and has not sent them since. */
	isRefused: boolean;
	/** Whether this opening has looked for a copy that a closed tab left. */
	reviewed: boolean;
	/** A copy taken from another slot, until this tab's own slot holds it. */
	adopted: StoredRecovery | null;
	revision: number;
	remote: ServerNotes | null;
	dirty: boolean;
	pending: {
		clientMutationId: string;
		markdown: string;
		expectedRevision: number;
	} | null;
	inFlight: Promise<boolean> | null;
	timer: ReturnType<typeof setTimeout> | null;
	listeners: Set<() => void>;
};

export const LOADING_NOTES: NotesView = {
	text: "",
	status: "loading",
	error: null,
	conflict: null,
};

/**
 * One entry per document, outside React, so a save that outlives its panel
 * still reads that document's text and every view of a document shares it.
 */
const entries = new Map<Id<"documents">, Entry>();

function entryFor(documentId: Id<"documents">): Entry {
	let entry = entries.get(documentId);
	if (!entry) {
		entry = {
			view: LOADING_NOTES,
			loaded: false,
			isRefused: false,
			reviewed: false,
			adopted: null,
			revision: 0,
			remote: null,
			dirty: false,
			pending: null,
			inFlight: null,
			timer: null,
			listeners: new Set(),
		};
		entries.set(documentId, entry);
	}
	return entry;
}

function publish(entry: Entry, change: Partial<NotesView>): void {
	entry.view = { ...entry.view, ...change };
	for (const listener of entry.listeners) listener();
}

function sharedKey(documentId: Id<"documents">): string {
	return RECOVERY_PREFIX + documentId;
}

function slotPrefix(documentId: Id<"documents">): string {
	return `${RECOVERY_PREFIX}${documentId}:`;
}

function ownKey(documentId: Id<"documents">): string {
	return ownSlot(slotPrefix(documentId));
}

function parseRecovery(raw: string): Recovery | null {
	try {
		const value = JSON.parse(raw) as unknown;
		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			return null;
		}
		const { markdown, revision, sent, updatedAt } = value as Record<
			string,
			unknown
		>;
		if (
			typeof markdown !== "string" ||
			typeof revision !== "number" ||
			!Number.isFinite(revision)
		) {
			return null;
		}
		if (sent !== undefined && typeof sent !== "string") return null;
		if (
			updatedAt !== undefined &&
			(typeof updatedAt !== "number" || !Number.isFinite(updatedAt))
		) {
			return null;
		}
		return {
			markdown,
			revision,
			...(sent !== undefined ? { sent } : {}),
			updatedAt: updatedAt ?? 0,
		};
	} catch {
		return null;
	}
}

function forget({ key, raw }: StoredRecovery): void {
	if (readItem(key) === raw) removeItem(key);
}

function releaseAdopted(entry: Entry): void {
	if (!entry.adopted) return;
	forget(entry.adopted);
	dropItem(entry.adopted.key);
	entry.adopted = null;
}

function keepRecovery(documentId: Id<"documents">, entry: Entry): void {
	const record: Recovery = {
		markdown: entry.view.text,
		revision: entry.revision,
		sent: entry.pending?.markdown,
		updatedAt: Date.now(),
	};
	const own = ownKey(documentId);
	const value = JSON.stringify(record);
	if (writeItem(own, value)) {
		releaseAdopted(entry);
		return;
	}
	const { adopted } = entry;
	if (!adopted || readItem(adopted.key) !== adopted.raw) return;
	if (writeItem(adopted.key, value)) {
		entry.adopted = { key: adopted.key, raw: value, recovery: record };
	}
}

function dropRecovery(documentId: Id<"documents">, entry: Entry): void {
	removeItem(ownKey(documentId));
	releaseAdopted(entry);
}

/**
 * The copies this tab may take: its own, then those it claimed, newest first.
 * Without locks no claim is possible, and only its own copy and the one from
 * before each tab had its own slot are safe to offer.
 */
function findRecoveries(
	documentId: Id<"documents">,
	claimedItems: ReadonlyMap<string, string> | null,
): StoredRecovery[] {
	const own = ownKey(documentId);
	return storageKeys()
		.filter((key) => {
			if (key === own) return true;
			if (!claimedItems) return key === sharedKey(documentId);
			const value = claimedItems.get(key);
			return value !== undefined && readItem(key) === value;
		})
		.flatMap((key) => {
			const raw = readItem(key);
			const recovery = raw === null ? null : parseRecovery(raw);
			return raw !== null && recovery ? [{ key, raw, recovery }] : [];
		})
		.sort((a, b) => {
			if (a.key === own) return -1;
			if (b.key === own) return 1;
			return b.recovery.updatedAt - a.recovery.updatedAt;
		});
}

export function subscribeNotes(
	documentId: Id<"documents">,
	listener: () => void,
): () => void {
	const entry = entryFor(documentId);
	const { listeners } = entry;
	if (listeners.size === 0) entry.reviewed = false;
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function notesView(documentId: Id<"documents">): NotesView {
	const entry = entries.get(documentId);
	return entry && !entry.isRefused ? entry.view : LOADING_NOTES;
}

/**
 * Take the notes off the screen until the server sends them again. Text that
 * was not saved stays in memory, and nothing is sent.
 */
export function refuseNotes(documentId: Id<"documents">): void {
	const entry = entryFor(documentId);
	if (entry.timer) clearTimeout(entry.timer);
	entry.timer = null;
	entry.isRefused = true;
	publish(entry, {});
}

/**
 * The server's copy, adopted only while nothing local is unsaved (D11). The
 * first one after each opening is also weighed against a recovery copy, once
 * it is known which tabs are still open.
 */
export function receiveNotes(
	documentId: Id<"documents">,
	remote: ServerNotes,
	save: SaveNotes,
): void {
	const entry = entryFor(documentId);
	entry.remote = remote;
	if (entry.loaded) adoptRemote(entry, remote);
	if (entry.isRefused) {
		entry.isRefused = false;
		publish(entry, {});
		void flushNotes(documentId, save);
	}
	if (entry.reviewed) return;
	entry.reviewed = true;
	const claim = claimItems(slotPrefix(documentId), sharedKey(documentId));
	void claim.then((claimedItems) => {
		if (entry.listeners.size === 0) {
			for (const key of claimedItems?.keys() ?? []) releaseItem(key);
			return;
		}
		if (!entry.loaded) {
			const { markdown, revision } = entry.remote ?? remote;
			entry.loaded = true;
			entry.revision = revision;
			publish(entry, { text: markdown, status: "saved" });
		}
		const before = entry.adopted?.key;
		recoverNotes(documentId, entry, claimedItems, save);
		const adopted = entry.adopted?.key;
		for (const key of claimedItems?.keys() ?? []) {
			if (key === before || key !== adopted) releaseItem(key);
		}
	});
}

function hasLocalWork(entry: Entry): boolean {
	return entry.dirty || entry.pending !== null || entry.view.conflict !== null;
}

function adoptRemote(entry: Entry, remote: ServerNotes): void {
	if (hasLocalWork(entry) || remote.revision <= entry.revision) return;
	entry.revision = remote.revision;
	publish(entry, { text: remote.markdown, status: "saved" });
}

function recoverNotes(
	documentId: Id<"documents">,
	entry: Entry,
	claimedItems: ReadonlyMap<string, string> | null,
	save: SaveNotes,
): void {
	if (hasLocalWork(entry)) return;
	const server = { markdown: entry.view.text, revision: entry.revision };
	const stored = findRecoveries(documentId, claimedItems).find((candidate) => {
		if (candidate.recovery.markdown !== server.markdown) return true;
		forget(candidate);
		return false;
	});
	if (!stored) return;
	const { recovery } = stored;
	const current =
		recovery.revision === server.revision || recovery.sent === server.markdown;
	entry.dirty = true;
	entry.adopted = stored.key === ownKey(documentId) ? null : stored;
	if (!current) entry.revision = recovery.revision;
	publish(entry, {
		text: recovery.markdown,
		status: current ? "unsaved" : "conflict",
		conflict: current ? null : server,
	});
	keepRecovery(documentId, entry);
	if (current) void flushNotes(documentId, save);
}

function edit(documentId: Id<"documents">, entry: Entry, text: string): void {
	entry.dirty = true;
	publish(entry, {
		text,
		status: entry.view.conflict ? "conflict" : "unsaved",
	});
	keepRecovery(documentId, entry);
}

export function editNotes(
	documentId: Id<"documents">,
	text: string,
	save: SaveNotes,
): void {
	const entry = entryFor(documentId);
	if (!entry.loaded || entry.isRefused) return;
	edit(documentId, entry, text);
	if (entry.timer) clearTimeout(entry.timer);
	entry.timer = setTimeout(() => {
		void flushNotes(documentId, save);
	}, SAVE_DELAY_MS);
}

export async function flushNotes(
	documentId: Id<"documents">,
	save: SaveNotes,
): Promise<boolean> {
	const entry = entryFor(documentId);
	if (entry.timer) {
		clearTimeout(entry.timer);
		entry.timer = null;
	}
	while (entry.inFlight) await entry.inFlight;
	if (entry.isRefused) return false;
	if (!entry.dirty && !entry.pending) return true;
	if (entry.view.conflict) return false;
	const markdown = entry.view.text;
	if (utf8Bytes(markdown) > MAX_OVERFLOW_BYTES) {
		publish(entry, {
			status: "error",
			error: "Overflow can hold up to 64 KiB of notes.",
		});
		return false;
	}
	const pending = entry.pending ?? {
		clientMutationId: crypto.randomUUID(),
		markdown,
		expectedRevision: entry.revision,
	};
	entry.pending = pending;
	keepRecovery(documentId, entry);
	publish(entry, { status: "saving" });
	const attempt = (async () => {
		try {
			const result = await save({ documentId, ...pending });
			entry.pending = null;
			if (!result.saved && result.markdown !== pending.markdown) {
				keepRecovery(documentId, entry);
				publish(entry, {
					status: "conflict",
					conflict: { markdown: result.markdown, revision: result.revision },
				});
				return false;
			}
			entry.revision = result.revision;
			entry.dirty = entry.view.text !== pending.markdown;
			if (entry.dirty) keepRecovery(documentId, entry);
			else dropRecovery(documentId, entry);
			publish(entry, {
				status: entry.dirty ? "unsaved" : "saved",
				error: null,
			});
			return true;
		} catch (cause) {
			const refusal = classifyRefusal(cause);
			if (refusal.terminal) {
				entry.pending = null;
				keepRecovery(documentId, entry);
			}
			publish(entry, {
				status: "error",
				error: refusal.message,
			});
			return false;
		}
	})();
	entry.inFlight = attempt;
	let saved: boolean;
	try {
		saved = await attempt;
	} finally {
		entry.inFlight = null;
	}
	if (entry.pending !== pending && pending.markdown !== markdown) {
		return await flushNotes(documentId, save);
	}
	return saved;
}

/** Replace the notes and save now; true once the server has them. */
export async function replaceNotes(
	documentId: Id<"documents">,
	text: string,
	save: SaveNotes,
): Promise<boolean> {
	const entry = entryFor(documentId);
	if (!entry.loaded || entry.isRefused || entry.view.conflict) return false;
	edit(documentId, entry, text);
	return await flushNotes(documentId, save);
}

export async function resolveNotes(
	documentId: Id<"documents">,
	keepMine: boolean,
	save: SaveNotes,
): Promise<void> {
	const entry = entryFor(documentId);
	const { conflict } = entry.view;
	if (!conflict || entry.isRefused) return;
	entry.revision = conflict.revision;
	if (keepMine) {
		entry.dirty = true;
		publish(entry, { conflict: null, status: "unsaved" });
		keepRecovery(documentId, entry);
		await flushNotes(documentId, save);
		return;
	}
	const { remote } = entry;
	const other =
		remote && remote.revision > conflict.revision ? remote : conflict;
	entry.revision = other.revision;
	entry.dirty = false;
	dropRecovery(documentId, entry);
	publish(entry, {
		conflict: null,
		text: other.markdown,
		status: "saved",
		error: null,
	});
}
