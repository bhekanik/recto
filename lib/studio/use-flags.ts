"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { FLAG_CLICK_EVENT, type FlagClickDetail } from "@/lib/editor/flags";
import type { HeldPlace } from "@/lib/editor/held-places";
import { dispatchModeSwitch } from "@/lib/keyboard/app-shortcuts";
import { type Flag, findFlags } from "@/lib/markdown/flags";
import { toast } from "@/lib/ui/toast";

import { type ShownMarkdownArgs, useShownMarkdown } from "./use-shown-markdown";

/**
 * The note field that is open: for a new flag, where it will go (it is
 * written with its note, one edit); for an existing one, which flag. Both are
 * numbers from when the field opened: `place` follows the text from there.
 */
export type FlagNoteDraft = {
	target: { kind: "new"; at: number } | { kind: "existing"; index: number };
	place: HeldPlace;
	rect: DOMRect;
	note: string;
};

/** A stable React key for a draft's field. */
export function draftKey(draft: FlagNoteDraft): string {
	return draft.target.kind === "new"
		? `new-${draft.target.at}`
		: `flag-${draft.target.index}`;
}

export type UseFlagsResult = {
	flags: Flag[];
	draft: FlagNoteDraft | null;
	/** ⌘⇧X: open a note at the caret; the flag lands when it closes. */
	addFlag: () => void;
	/**
	 * Save the draft's note (empty keeps a bare flag) and return to the text.
	 * False when its place is gone: the field stays open with the words.
	 */
	saveNote: (note: string) => boolean;
	/**
	 * Escape: leave an existing note as it was, or drop a new flag bare.
	 * Either way, back to the text after the flag.
	 */
	closeDraft: () => void;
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

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the document changes
	useEffect(() => {
		setDraft(null);
	}, [activeDocId]);

	const flags = useMemo(() => findFlags(markdown), [markdown]);

	const openDraft = useCallback(
		(index: number, note: string) => {
			const flags = getHandle()?.flags;
			const rect = flags?.rect(index);
			const place = rect && flags?.hold({ index });
			if (place)
				setDraft({ target: { kind: "existing", index }, place, rect, note });
		},
		[getHandle],
	);

	const addFlag = useCallback(() => {
		// One task later: the editors adopt a caret move from the DOM's
		// selectionchange, which can still be queued behind this keydown, and
		// the flag must land where the caret is now, not a keystroke ago.
		setTimeout(() => {
			const flags = getHandle()?.flags;
			const anchor = flags?.caretAnchor();
			const place = anchor && flags?.hold({ at: anchor.at });
			if (!place) return;
			setDraft({
				target: { kind: "new", at: anchor.at },
				place,
				rect: anchor.rect,
				note: "",
			});
		}, 0);
	}, [getHandle]);

	const draftRef = useRef(draft);
	draftRef.current = draft;

	const takePlace = useCallback(
		({ place, target, note }: FlagNoteDraft): number | null => {
			const handle = getHandle();
			const found = handle?.flags?.take(place) ?? null;
			if (!handle || found === null || target.kind === "new") return found;
			const flag = findFlags(handle.getCanonicalMarkdown())[found];
			return flag?.note === note ? found : null;
		},
		[getHandle],
	);

	const saveNote = useCallback(
		(note: string) => {
			const current = draftRef.current;
			if (!current) return true;
			const flags = getHandle()?.flags;
			const found = takePlace(current);
			const isNew = current.target.kind === "new";
			const isChanged = isNew || note.trim() !== current.note;
			// The flag and its note are one edit, so one undo takes both.
			const isLost =
				found === null || (isNew && flags?.insertAt(found, note) === null);
			if (isLost && isChanged) {
				toast(
					"Note not saved because the text around it changed. Copy the note, then add it again.",
					"error",
				);
				return false;
			}
			setDraft(null);
			if (!isNew && found !== null) {
				if (isChanged) flags?.setNote(found, note);
				flags?.goTo(found);
			}
			refresh();
			return true;
		},
		[getHandle, refresh, takePlace],
	);

	const closeDraft = useCallback(() => {
		const current = draftRef.current;
		setDraft(null);
		if (!current) return;
		const flags = getHandle()?.flags;
		const found = takePlace(current);
		if (found === null) return;
		if (current.target.kind === "new") {
			flags?.insertAt(found, "");
			refresh();
		} else {
			flags?.goTo(found);
		}
	}, [getHandle, refresh, takePlace]);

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
			const note = findFlags(getHandle()?.getCanonicalMarkdown() ?? "")[index]
				?.note;
			if (note !== undefined) openDraft(index, note);
		};
		window.addEventListener(FLAG_CLICK_EVENT, onClick);
		return () => window.removeEventListener(FLAG_CLICK_EVENT, onClick);
	}, [getHandle, openDraft]);

	return {
		flags,
		draft,
		addFlag,
		saveNote,
		closeDraft,
		goToFlag,
		resolveFlag,
	};
}
