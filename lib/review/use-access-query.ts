import type {
	FunctionArgs,
	FunctionReference,
	FunctionReturnType,
} from "convex/server";

import { type LiveQuery, useLiveQuery } from "@/lib/live-query/use-live-query";
import { classifyRefusal } from "@/lib/sync/refusal";

/**
 * A live query on a document the caller may lose access to: `data` is null
 * without access. A backend from before ADR-49 refuses with `not_found` where a
 * newer one answers null.
 */
export function useAccessQuery<Query extends FunctionReference<"query">>(
	query: Query,
	args: FunctionArgs<Query> | "skip",
): LiveQuery<FunctionReturnType<Query> | null> {
	const live = useLiveQuery(query, args);
	return classifyRefusal(live.error).code === "not_found"
		? { ...live, data: null, error: null, isStuck: false }
		: live;
}
