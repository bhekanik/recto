"use client";

import { useMutation } from "convex/react";
import { useCallback, useRef, useState } from "react";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { askConfirm, askText } from "@/lib/ui/ask";
import { toast } from "@/lib/ui/toast";
import { reconcileDeletedDocument } from "@/lib/workspace/operations";
import { openDocumentIdsFromTree } from "@/lib/workspace/queries";
import { useWorkspace } from "@/lib/workspace/workspace-context";

export type OpeningDraft = {
	paneId: string;
	target: Id<"documents"> | "waiting" | "failed";
};

export function useDocumentActions(acceptInput = false) {
	const [draft, setDraft] = useState<OpeningDraft | null>(null);
	const pending = useRef(false);
	const finishDraft = useCallback(() => setDraft(null), []);
	const { workspace, actions } = useWorkspace();
	const [creating, setCreating] = useState(false);

	const createDocument = useMutation(api.documents.create).withOptimisticUpdate(
		(store) => {
			const current = store.getQuery(api.documents.list, {});
			if (current === undefined) return;
			store.setQuery(api.documents.list, {}, [
				{
					_id: crypto.randomUUID() as Id<"documents">,
					title: "Untitled",
					titleMode: "derived" as const,
					wordCount: 0,
					updatedAt: Date.now(),
					documentUuid: undefined,
				},
				...current,
			]);
		},
	);
	const renameDocument = useMutation(api.documents.rename).withOptimisticUpdate(
		(store, { documentId, title }) => {
			const current = store.getQuery(api.documents.list, {});
			if (current === undefined) return;
			store.setQuery(
				api.documents.list,
				{},
				current.map((doc) =>
					doc._id === documentId
						? {
								...doc,
								title,
								titleMode: "manual" as const,
								updatedAt: Date.now(),
							}
						: doc,
				),
			);
		},
	);
	const removeDocument = useMutation(api.documents.remove).withOptimisticUpdate(
		(store, { documentId }) => {
			const current = store.getQuery(api.documents.list, {});
			if (current === undefined) return;
			store.setQuery(
				api.documents.list,
				{},
				current.filter((doc) => doc._id !== documentId),
			);
		},
	);

	const paneId = workspace?.activePaneId;
	const create = useCallback(async () => {
		if (pending.current || draft) return;
		pending.current = true;
		if (paneId && acceptInput) setDraft({ paneId, target: "waiting" });
		setCreating(true);
		try {
			const { documentId } = await createDocument({});
			if (paneId) actions.setPaneDocument(paneId, documentId);
			setDraft((current) => current && { ...current, target: documentId });
		} catch {
			setDraft((current) => current && { ...current, target: "failed" });
			toast("The document was not created. Try again.", "error");
		} finally {
			pending.current = false;
			setCreating(false);
		}
	}, [actions, createDocument, paneId, draft, acceptInput]);

	const rename = useCallback(
		async (documentId: Id<"documents">, current: string) => {
			const title = await askText({
				title: "Rename document",
				label: "Title",
				initial: current,
				confirm: "Rename",
			});
			if (!title || title === current) return;
			try {
				await renameDocument({ documentId, title });
			} catch {
				toast("The document was not renamed. Try again.", "error");
			}
		},
		[renameDocument],
	);

	const remove = useCallback(
		async (documentId: Id<"documents">, title: string) => {
			if (!workspace) return;
			const agreed = await askConfirm({
				title: `Delete "${title}"?`,
				description:
					"This removes the document, its versions and its comments for good.",
				confirm: "Delete",
			});
			if (!agreed) return;
			try {
				await removeDocument({ documentId });
			} catch {
				toast("The document was not deleted. Try again.", "error");
				return;
			}
			const remaining = openDocumentIdsFromTree(workspace.paneTree).filter(
				(id) => id !== documentId,
			);
			actions.replaceWorkspace(
				reconcileDeletedDocument(
					workspace.paneTree,
					documentId,
					remaining[0] ?? null,
				),
				workspace.activePaneId,
			);
		},
		[actions, removeDocument, workspace],
	);

	return { create, creating, rename, remove, draft, finishDraft };
}
