"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { FLAG_CLICK_EVENT, type FlagClickDetail } from "@/lib/editor/flags";
import type { HeldPlace } from "@/lib/editor/held-places";
import { dispatchModeSwitch } from "@/lib/keyboard/app-shortcuts";
import { type Flag, findFlags } from "@/lib/markdown/flags";
import { toast } from "@/lib/ui/toast";

import { type ShownMarkdownArgs, useShownMarkdown } from "./use-shown-markdown";

/**
 * The note field that is open, for a new flag (written with its note, one
 * edit) or an existing one. `place` follows it as the text changes, and `id`
 * is a new one each time a field opens, so no field gets another one's words.
 */
export type FlagNoteDraft = {
	id: number;
	kind: "new" | "existing";
	place: HeldPlace;
	rect: DOMRect;
	note: string;
};

export type UseFlagsResult = {
	flags: Flag[];
	draft: FlagNoteDraft | null;
	/** ⌘⇧X: open a note at the caret; the flag lands when it closes. */
	addFlag: () => void;
	writeNote: (id: number, note: string) => void;
	/**
	 * Save the draft's note (empty keeps a bare flag) and return to the text.
	 * False when the text did not take it: the field stays open with the words.
	 */
	saveNote: (id: number, note: string) => boolean;
	/**
	 * Escape: leave an existing note as it was, or drop a new flag bare.
	 * Either way, back to the text after the flag.
	 */
	closeDraft: (id: number) => void;
	discardDraft: (id: number) => void;
	goToFlag: (index: number) => void;
	resolveFlag: (index: number) => void;
};

/**
 * Writing flags for the active document. The list is read from the live editor
 * while a panel shows it (like the outline) so typing stays off the parse
 * path; edits go through the active pane's editor so they land in its history
 * and sync like any other keystroke.
 */
export function useFlags(source: ShownMarkdownArgs): UseFlagsResult {
	const { activeDocId } = source;
	const { markdown, getHandle, refresh } = useShownMarkdown(source);
	const [draft, setDraft] = useState<FlagNoteDraft | null>(null);

	const draftRef = useRef<FlagNoteDraft | null>(null);
	const noteRef = useRef("");
	const lastIdRef = useRef(0);
	const addTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

	const showDraft = useCallback((next: Omit<FlagNoteDraft, "id"> | null) => {
		draftRef.current?.place.release();
		lastIdRef.current += 1;
		draftRef.current = next && { ...next, id: lastIdRef.current };
		noteRef.current = next?.note ?? "";
		setDraft(draftRef.current);
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the document changes
	useEffect(
		() => () => {
			clearTimeout(addTimerRef.current);
			showDraft(null);
		},
		[activeDocId],
	);

	const flags = useMemo(() => findFlags(markdown), [markdown]);

	const noteAt = useCallback(
		(index: number) =>
			findFlags(getHandle()?.getCanonicalMarkdown() ?? "")[index]?.note,
		[getHandle],
	);

	const findDraft = useCallback(
		({ place, kind, note }: FlagNoteDraft): number | null => {
			const found = getHandle()?.flags?.find(place) ?? null;
			if (found === null || kind === "new") return found;
			return noteAt(found) === note ? found : null;
		},
		[getHandle, noteAt],
	);

	const saveDraft = useCallback(
		(note: string, returnsToText: boolean): boolean => {
			const current = draftRef.current;
			if (!current) return true;
			draftRef.current = null;
			const flags = getHandle()?.flags;
			const found = findDraft(current);
			const isNew = current.kind === "new";
			const isChanged = note.trim() !== current.note;
			// The flag and its note are one edit, so one undo takes both.
			const isSaved =
				found !== null &&
				(isNew
					? (flags?.insertAt(found, note) ?? null) !== null
					: !isChanged || flags?.setNote(found, note));
			draftRef.current = current;
			if (!isSaved && isChanged) {
				toast(
					found === null
						? "Note not saved because the text around it changed. Copy the note, then add it again."
						: "Note not saved because the text can't be edited now. Try again in a moment.",
					"error",
				);
				return false;
			}
			showDraft(null);
			if (returnsToText && !isNew && found !== null) flags?.goTo(found);
			refresh();
			return true;
		},
		[findDraft, getHandle, refresh, showDraft],
	);

	const saveNote = useCallback(
		(id: number, note: string) =>
			draftRef.current?.id !== id || saveDraft(note, true),
		[saveDraft],
	);

	const writeNote = useCallback((id: number, note: string) => {
		if (draftRef.current?.id === id) noteRef.current = note;
	}, []);

	const openFlag = useCallback(
		(index: number) => {
			const flags = getHandle()?.flags;
			const place = flags?.hold({ index });
			if (!place) return;
			const isFree = saveDraft(noteRef.current, false);
			const found = (isFree ? flags?.find(place) : null) ?? -1;
			const rect = flags?.rect(found);
			const note = noteAt(found);
			if (rect && note !== undefined)
				showDraft({ kind: "existing", place, rect, note });
			else place.release();
		},
		[getHandle, noteAt, saveDraft, showDraft],
	);

	const addFlag = useCallback(() => {
		// One task later: the editors adopt a caret move from the DOM's
		// selectionchange, which can still be queued behind this keydown, and
		// the flag must land where the caret is now, not a keystroke ago.
		clearTimeout(addTimerRef.current);
		addTimerRef.current = setTimeout(() => {
			const flags = getHandle()?.flags;
			const anchor = flags?.caretAnchor();
			if (!flags || !anchor) return;
			const open = draftRef.current;
			if (open?.kind === "new" && flags.find(open.place) === anchor.at) return;
			const place = flags.hold({ at: anchor.at });
			if (place && saveDraft(noteRef.current, false))
				showDraft({ kind: "new", place, rect: anchor.rect, note: "" });
			else place?.release();
		}, 0);
	}, [getHandle, saveDraft, showDraft]);

	const closeDraft = useCallback(
		(id: number) => {
			const current = draftRef.current;
			if (current?.id !== id) return;
			const flags = getHandle()?.flags;
			const found = findDraft(current);
			showDraft(null);
			if (found === null) return;
			if (current.kind === "new") {
				flags?.insertAt(found, "");
				refresh();
			} else {
				flags?.goTo(found);
			}
		},
		[findDraft, getHandle, refresh, showDraft],
	);

	const discardDraft = useCallback(
		(id: number) => {
			if (draftRef.current?.id === id) showDraft(null);
		},
		[showDraft],
	);

	const goToFlag = useCallback(
		(index: number) => {
			// The panel stays open: the writer is working down the list.
			const flags = getHandle()?.flags;
			if (flags) {
				flags.goTo(index);
				return;
			}
			// Preview can't hold a caret: switch the pane to rich text, then go
			// once the editor has mounted and seeded (two frames, as find does).
			if (!activeDocId) return;
			dispatchModeSwitch("rich");
			requestAnimationFrame(() => {
				requestAnimationFrame(() => getHandle()?.flags?.goTo(index));
			});
		},
		[activeDocId, getHandle],
	);

	const resolveFlag = useCallback(
		(index: number) => {
			getHandle()?.flags?.remove(index);
			refresh();
		},
		[getHandle, refresh],
	);

	// Clicking a flag in the text opens its note.
	useEffect(() => {
		const onClick = (event: Event) => {
			const { index } = (event as CustomEvent<FlagClickDetail>).detail;
			openFlag(index);
		};
		window.addEventListener(FLAG_CLICK_EVENT, onClick);
		return () => window.removeEventListener(FLAG_CLICK_EVENT, onClick);
	}, [openFlag]);

	return {
		flags,
		draft,
		addFlag,
		writeNote,
		saveNote,
		closeDraft,
		discardDraft,
		goToFlag,
		resolveFlag,
	};
}
