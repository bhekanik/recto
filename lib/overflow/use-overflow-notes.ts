"use client";

import { useMutation } from "convex/react";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useSyncExternalStore,
} from "react";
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
	refuseNotes,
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
	const read = () => (documentId ? notesView(documentId) : LOADING_NOTES);
	const view = useSyncExternalStore(subscribe, read, () => LOADING_NOTES);

	useLayoutEffect(() => {
		if (documentId && isRefusal(error)) refuseNotes(documentId);
	}, [documentId, error]);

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
			if (documentId) editNotes(documentId, next, save);
		},
		[documentId, save],
	);
	const replaceAndSave = useCallback(
		async (next: string) =>
			documentId ? await replaceNotes(documentId, next, save) : false,
		[documentId, save],
	);
	const resolve = useCallback(
		async (keepMine: boolean) => {
			if (documentId) await resolveNotes(documentId, keepMine, save);
		},
		[documentId, save],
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
		currentText: () => (documentId ? notesView(documentId).text : ""),
	};
}

export type OverflowNotes = ReturnType<typeof useOverflowNotes>;
