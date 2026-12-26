import { useConvex, useQuery_experimental } from "convex/react";
import {
	type FunctionArgs,
	type FunctionReference,
	type FunctionReturnType,
	getFunctionName,
} from "convex/server";
import { useCallback, useEffect, useRef } from "react";

import {
	askAgain,
	isRefusal,
	reportAnswer,
	reportFailure,
	useAsking,
} from "./reask";

export type LiveQuery<Data> = {
	data: Data | undefined;
	error: Error | null;
	isStuck: boolean;
	retry: () => void;
};

export function useLiveQuery<Query extends FunctionReference<"query">>(
	query: Query,
	args: FunctionArgs<Query> | "skip",
): LiveQuery<FunctionReturnType<Query>> {
	const client = useConvex();
	const key =
		args === "skip"
			? null
			: `${getFunctionName(query)}:${JSON.stringify(args)}`;
	const asking = useAsking(key);
	const isAsking = asking?.status === "asking";
	const result = useQuery_experimental({
		query,
		args: isAsking ? "skip" : args,
	});

	type Kept = {
		key: string | null;
		data: FunctionReturnType<Query> | undefined;
		error: Error | null;
	};
	const keptRef = useRef<Kept>({ key, data: undefined, error: null });
	if (keptRef.current.key !== key) {
		keptRef.current = { key, data: undefined, error: null };
	}
	const failure = result.status === "error" ? result.error : null;
	const isRefused = failure !== null && isRefusal(failure);
	const wasRefused = isRefusal(keptRef.current.error);
	if (result.status === "success") {
		keptRef.current = { key, data: result.data, error: null };
	} else if (isRefused) {
		keptRef.current = { key, data: undefined, error: failure };
	} else if (!wasRefused && failure) {
		keptRef.current = { key, data: keptRef.current.data, error: failure };
	} else if (!wasRefused && !isAsking) {
		keptRef.current = { key, data: undefined, error: null };
	}
	const { data, error } = keptRef.current;

	const failedRef = useRef({ client, query, args, failure });
	failedRef.current = { client, query, args, failure };
	const askingStatus = asking?.status;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new answer can fail the same way as the last one
	useEffect(() => {
		if (key === null) return;
		const { client, query, args, failure: error } = failedRef.current;
		if (error && args !== "skip") {
			const requests = { [key]: { query, args } };
			reportFailure(key, { client, requests, error });
		} else if (result.status === "success") reportAnswer(key);
	}, [key, result.status, isRefused, askingStatus]);

	const retry = useCallback(() => {
		if (key !== null) askAgain(key);
	}, [key]);
	return {
		data,
		error,
		isStuck: error !== null && (isRefusal(error) || Boolean(asking?.isStuck)),
		retry,
	};
}
