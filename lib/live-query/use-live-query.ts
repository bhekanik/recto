import { useQuery_experimental } from "convex/react";
import {
	type FunctionArgs,
	type FunctionReference,
	type FunctionReturnType,
	getFunctionName,
} from "convex/server";
import { useCallback, useEffect, useRef } from "react";

import { classifyRefusal } from "@/lib/sync/refusal";
import {
	askAgain,
	isStuck,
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

export const isRefusal = (error: unknown) =>
	classifyRefusal(error).code !== undefined;

export function useLiveQuery<Query extends FunctionReference<"query">>(
	query: Query,
	args: FunctionArgs<Query> | "skip",
): LiveQuery<FunctionReturnType<Query>> {
	const key =
		args === "skip"
			? null
			: `${getFunctionName(query)}:${JSON.stringify(args)}`;
	const asking = useAsking(key);
	const result = useQuery_experimental({
		query,
		args: asking.isResting ? "skip" : args,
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
	if (result.status === "success") {
		keptRef.current = { key, data: result.data, error: null };
	} else if (failure) {
		const data = isRefused ? undefined : keptRef.current.data;
		keptRef.current = { key, data, error: failure };
	} else if (!keptRef.current.error) {
		keptRef.current = { key, data: undefined, error: null };
	}
	const { data, error } = keptRef.current;

	const failureRef = useRef(failure);
	failureRef.current = failure;
	useEffect(() => {
		if (key === null) return;
		if (result.status === "success") reportAnswer(key);
		else if (failureRef.current) {
			reportFailure(key, failureRef.current, isRefused);
		}
	}, [key, result.status, isRefused]);

	const retry = useCallback(() => {
		if (key !== null) askAgain(key);
	}, [key]);
	return {
		data,
		error,
		isStuck:
			error !== null && (isRefusal(error) || isStuck({ ...asking, error })),
		retry,
	};
}
