import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useLiveQuery } from "@/lib/live-query/use-live-query";

type DocumentSharing = {
	isUnknown: boolean;
	isShared: boolean;
	isOwned: boolean;
	canComment: boolean;
	retry: (() => void) | null;
};

export function useDocumentSharing({
	documentId,
	isListedAsOwned,
	hasShareEnded,
}: {
	documentId: Id<"documents"> | null;
	isListedAsOwned: boolean;
	hasShareEnded: boolean;
}): DocumentSharing {
	const { data, error, retry } = useLiveQuery(
		api.review.documentShareState,
		documentId ? { documentId } : "skip",
	);
	const hasFailed = data === undefined && error !== null;
	const isOwned = isListedAsOwned || data?.role === "owner";
	return {
		isUnknown: documentId !== null && data === undefined,
		isShared: data?.shared ?? false,
		isOwned,
		canComment:
			documentId !== null &&
			!hasShareEnded &&
			(hasFailed ? isOwned : !data || Boolean(data.role)),
		retry: hasFailed ? retry : null,
	};
}
