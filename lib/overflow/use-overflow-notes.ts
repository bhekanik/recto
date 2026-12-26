"use client";

import { useMutation } from "convex/react";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isRefusal } from "@/lib/live-query/reask";
import { useLiveQuery } from "@/lib/live-query/use-live-query";
import {
	editNotes,
	flushNotes,
	LOADING_NOTES,
	notesView,
	receiveNotes,
	replaceNotes,
	resolveNotes,
	subscribeNotes,
} from "./notes-store";

export type { OverflowStatus } from "./notes-store";

/**
 * A document's Overflow notes, edited locally and saved with the server's
 * revision as a compare-and-set (`overflow.save`).
 *
 * The server's copy is adopted only while nothing local is unsaved (D11), so a
 * remote change never replaces what the writer is typing. A conflict keeps
 * both copies until the writer picks one. A failed save keeps its request id
 * and is sent again before any newer text, so after a lost reply the server
 * replays it instead of reporting the writer's own text as a conflict.
 * Unsaved text is also kept in local storage until the server acknowledges it,
 * and switching document saves at once.
 */
export function useOverflowNotes(documentId: Id<"documents"> | null) {
	const {
		data: remote,
		error,
		retry,
	} = useLiveQuery(api.overflow.get, documentId ? { documentId } : "skip");
	const save = useMutation(api.overflow.save);

	const subscribe = useCallback(
		(listener: () => void) =>
			documentId ? subscribeNotes(documentId, listener) : () => {},
		[documentId],
	);
	const isRefused = error !== null && isRefusal(error);
	const shownId = isRefused ? null : documentId;
	const read = () => (shownId ? notesView(shownId) : LOADING_NOTES);
	const view = useSyncExternalStore(subscribe, read, () => LOADING_NOTES);

	useEffect(() => {
		if (remote && documentId) receiveNotes(documentId, remote, save);
	}, [remote, documentId, save]);

	useEffect(() => {
		if (!documentId) return;
		return () => {
			void flushNotes(documentId, save);
		};
	}, [documentId, save]);

	const flush = useCallback(
		async () => (documentId ? await flushNotes(documentId, save) : false),
		[documentId, save],
	);
	const setText = useCallback(
		(next: string) => {
			if (shownId) editNotes(shownId, next, save);
		},
		[shownId, save],
	);
	const replaceAndSave = useCallback(
		async (next: string) =>
			shownId ? await replaceNotes(shownId, next, save) : false,
		[shownId, save],
	);
	const resolve = useCallback(
		async (keepMine: boolean) => {
			if (shownId) await resolveNotes(shownId, keepMine, save);
		},
		[shownId, save],
	);

	return {
		...view,
		setText,
		flush,
		replaceAndSave,
		resolve,
		/** Set when the notes did not load and there is no copy to show. */
		retryLoad: error && view.status === "loading" ? retry : null,
		/** The text as the latest edit left it, for actions outside React's render. */
		currentText: () => (shownId ? notesView(shownId).text : ""),
	};
}

export type OverflowNotes = ReturnType<typeof useOverflowNotes>;
