import { z } from "zod";
import type { Id } from "@/convex/_generated/dataModel";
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

const recoverySchema = z.object({
	markdown: z.string(),
	/** The server revision this text was edited from. */
	revision: z.number(),
	/** Text of a save that had not been answered when this was written. */
	sent: z.string().optional(),
});

type Recovery = z.infer<typeof recoverySchema>;

const tooLargeSchema = z.object({
	data: z.object({ code: z.literal("too_large") }),
});

type Entry = {
	view: NotesView;
	loaded: boolean;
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

function readRecovery(documentId: Id<"documents">): Recovery | null {
	try {
		const raw = window.localStorage.getItem(RECOVERY_PREFIX + documentId);
		if (!raw) return null;
		const parsed = recoverySchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

function keepRecovery(documentId: Id<"documents">, entry: Entry): void {
	try {
		const record: Recovery = {
			markdown: entry.view.text,
			revision: entry.revision,
			sent: entry.pending?.markdown,
		};
		window.localStorage.setItem(
			RECOVERY_PREFIX + documentId,
			JSON.stringify(record),
		);
	} catch {}
}

/** Drop the copy of `markdown`, leaving a different one another tab wrote. */
function dropRecovery(documentId: Id<"documents">, markdown: string): void {
	try {
		if (readRecovery(documentId)?.markdown !== markdown) return;
		window.localStorage.removeItem(RECOVERY_PREFIX + documentId);
	} catch {}
}

export function subscribeNotes(
	documentId: Id<"documents">,
	listener: () => void,
): () => void {
	const { listeners } = entryFor(documentId);
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function notesView(documentId: Id<"documents">): NotesView {
	return entries.get(documentId)?.view ?? LOADING_NOTES;
}

/**
 * The server's copy. The first one is weighed against a recovery copy; later
 * ones are adopted only while nothing local is unsaved (D11).
 */
export function receiveNotes(
	documentId: Id<"documents">,
	remote: ServerNotes,
	save: SaveNotes,
): void {
	const entry = entryFor(documentId);
	entry.remote = remote;
	if (entry.loaded) {
		if (entry.dirty || entry.pending || entry.view.conflict) return;
		if (remote.revision <= entry.revision) return;
		entry.revision = remote.revision;
		publish(entry, { text: remote.markdown, status: "saved" });
		return;
	}
	entry.loaded = true;
	const recovery = readRecovery(documentId);
	if (!recovery || recovery.markdown === remote.markdown) {
		if (recovery) dropRecovery(documentId, recovery.markdown);
		entry.revision = remote.revision;
		publish(entry, { text: remote.markdown, status: "saved" });
		return;
	}
	entry.dirty = true;
	if (
		recovery.revision === remote.revision ||
		recovery.sent === remote.markdown
	) {
		entry.revision = remote.revision;
		publish(entry, { text: recovery.markdown, status: "unsaved" });
		void flushNotes(documentId, save);
		return;
	}
	entry.revision = recovery.revision;
	publish(entry, {
		text: recovery.markdown,
		status: "conflict",
		conflict: { markdown: remote.markdown, revision: remote.revision },
	});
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
	if (!entry.loaded) return;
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
			if (!result.saved) {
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
			else dropRecovery(documentId, pending.markdown);
			publish(entry, {
				status: entry.dirty ? "unsaved" : "saved",
				error: null,
			});
			return true;
		} catch (cause) {
			if (tooLargeSchema.safeParse(cause).success) entry.pending = null;
			publish(entry, {
				status: "error",
				error:
					cause instanceof Error
						? cause.message
						: "The notes could not be saved.",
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
	if (saved && pending.markdown !== markdown) {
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
	if (!entry.loaded || entry.view.conflict) return false;
	edit(documentId, entry, text);
	return await flushNotes(documentId, save);
}

export async function resolveNotes(
	documentId: Id<"documents">,
	keepMine: boolean,
	save: SaveNotes,
): Promise<void> {
	const entry = entryFor(documentId);
	const { conflict, text } = entry.view;
	if (!conflict) return;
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
	dropRecovery(documentId, text);
	publish(entry, {
		conflict: null,
		text: other.markdown,
		status: "saved",
		error: null,
	});
}
