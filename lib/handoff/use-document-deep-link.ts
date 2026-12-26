"use client";

import { useEffect, useRef, useState } from "react";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAccessQuery } from "@/lib/review/use-access-query";
import { toast } from "@/lib/ui/toast";

import {
	isPlausibleDocumentId,
	parseDocSearchParam,
	resolveDocumentDeepLink,
	stripDocSearchParam,
} from "./document-link";

/**
 * Apply `/?doc=<id>` once the workspace has hydrated, then strip the param
 * with `history.replaceState` so a refresh does not re-apply it. A link that
 * opens nothing says so and leaves the workspace as it was. Returns true
 * once there is no link left to apply.
 */
export function useDocumentDeepLink(args: {
	enabled: boolean;
	documents: { _id: string }[] | undefined;
	activePaneId: string | undefined;
	setPaneDocument: (paneId: string, documentId: Id<"documents">) => void;
}): boolean {
	const applied = useRef(false);
	const [settled, setSettled] = useState(false);
	const param =
		typeof window === "undefined"
			? null
			: parseDocSearchParam(window.location.search);

	const listed =
		args.documents !== undefined && param !== null
			? args.documents.some((doc) => doc._id === param)
			: false;
	const needsAccessQuery =
		args.enabled &&
		args.documents !== undefined &&
		param !== null &&
		isPlausibleDocumentId(param) &&
		!listed;

	const answer = useAccessQuery(
		api.review.documentShareState,
		needsAccessQuery ? { documentId: param as Id<"documents"> } : "skip",
	);
	const access = answer instanceof Error ? null : answer;

	useEffect(() => {
		if (applied.current) return;
		if (!args.enabled || !args.activePaneId || args.documents === undefined) {
			return;
		}
		const current =
			typeof window === "undefined"
				? null
				: parseDocSearchParam(window.location.search);
		const listedIds = new Set(args.documents.map((doc) => doc._id));
		const resolution = resolveDocumentDeepLink({
			param: current,
			listedIds,
			access: listedIds.has(current ?? "")
				? { role: "owner" }
				: needsAccessQuery
					? access
					: current !== null && !isPlausibleDocumentId(current)
						? null
						: undefined,
		});
		if (resolution.kind === "wait") return;
		if (resolution.kind === "open") {
			args.setPaneDocument(
				args.activePaneId,
				resolution.documentId as Id<"documents">,
			);
		}
		if (resolution.kind === "broken") {
			toast(
				"That link didn't open a document. It may be wrong, or the document isn't shared with you.",
				"info",
			);
		}
		window.history.replaceState(
			null,
			"",
			stripDocSearchParam(window.location.href),
		);
		applied.current = true;
		setSettled(true);
	}, [
		args.enabled,
		args.activePaneId,
		args.documents,
		args.setPaneDocument,
		access,
		needsAccessQuery,
	]);

	return settled;
}
