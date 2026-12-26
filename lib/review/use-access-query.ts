import { useQuery_experimental } from "convex/react";
import type {
	FunctionArgs,
	FunctionReference,
	FunctionReturnType,
} from "convex/server";

import { classifyRefusal } from "@/lib/sync/refusal";

/**
 * A query on a document the caller may lose access to: null without access,
 * undefined while loading, and any other failure as a value, because `useQuery`
 * throws it and takes the whole page down. A backend from before ADR-49 refuses
 * with `not_found` where a newer one answers null.
 */
export function useAccessQuery<Query extends FunctionReference<"query">>(
	query: Query,
	args: FunctionArgs<Query> | "skip",
): FunctionReturnType<Query> | null | undefined | Error {
	const result = useQuery_experimental({ query, args });
	if (result.status === "pending") return undefined;
	if (result.status === "success") return result.data;
	return classifyRefusal(result.error).code === "not_found"
		? null
		: result.error;
}
