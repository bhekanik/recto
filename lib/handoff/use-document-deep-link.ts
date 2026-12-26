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
	/** The list failed, so the link is checked by itself. */
	canOpenUnlisted?: boolean;
	activePaneId: string | undefined;
	setPaneDocument: (paneId: string, documentId: Id<"documents">) => void;
}): boolean {
	const applied = useRef(false);
	const [settled, setSettled] = useState(false);
	const param =
		typeof window === "undefined"
			? null
			: parseDocSearchParam(window.location.search);

	const { documents } = args;
	const canCheck = documents !== undefined || Boolean(args.canOpenUnlisted);
	const listed = documents?.some((doc) => doc._id === param) ?? false;
	const needsAccessQuery =
		!settled &&
		args.enabled &&
		canCheck &&
		param !== null &&
		isPlausibleDocumentId(param) &&
		!listed;

	const { data: access, isStuck } = useAccessQuery(
		api.review.documentShareState,
		needsAccessQuery ? { documentId: param as Id<"documents"> } : "skip",
	);

	useEffect(() => {
		if (applied.current) return;
		if (!args.enabled || !args.activePaneId || !canCheck) return;
		const current =
			typeof window === "undefined"
				? null
				: parseDocSearchParam(window.location.search);
		const listedIds = new Set(documents?.map((doc) => doc._id));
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
		if (resolution.kind === "wait") {
			if (!isStuck) return;
			toast(
				"Recto could not check that link. Reload the page to try it again.",
				"info",
			);
			applied.current = true;
			setSettled(true);
			return;
		}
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
		canCheck,
		documents,
		args.setPaneDocument,
		access,
		isStuck,
		needsAccessQuery,
	]);

	return settled;
}
