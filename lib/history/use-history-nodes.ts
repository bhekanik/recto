"use client";

import { type RequestForQueries, useConvex, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
	askAgain,
	isRefusal,
	reportAnswer,
	reportFailure,
	stopAsking,
	useAsking,
} from "@/lib/live-query/reask";
import {
	coverHistory,
	type HistoryRange,
	OPENING_RANGES,
	rangeKey,
} from "./history-ranges";

type Page = FunctionReturnType<typeof api.docNodes.listRange>;
type StoredNode = Page["nodes"][number];
type Loading = {
	documentId: Id<"documents"> | null;
	ranges: HistoryRange[];
	opened: boolean;
	isHeadSettled: boolean;
};

/**
 * How long a whole history may lack the document's head. One answer from the
 * server updates both, so a head that is still missing after this has no row.
 */
const HEAD_WAIT_MS = 3_000;

const NEWEST = "newest";

function answered<Value>(result: Value | Error | undefined): Value | undefined {
	return result instanceof Error ? undefined : result;
}

const historyKey = (documentId: Id<"documents">) => `history:${documentId}`;

export function useHistoryFailure(documentId: Id<"documents">) {
	const key = historyKey(documentId);
	const asking = useAsking(key);
	const retry = useCallback(() => askAgain(key), [key]);
	return {
		error: asking?.error ?? null,
		isStuck: asking?.isStuck ?? false,
		retry,
	};
}

const startLoading = (documentId: Id<"documents"> | null): Loading => ({
	documentId,
	ranges: OPENING_RANGES,
	opened: false,
	isHeadSettled: false,
});

/** The whole history, or undefined until it is loaded and holds the head. */
export function useHistoryNodes(
	documentId: Id<"documents"> | null,
	headNodeId: string | undefined,
): StoredNode[] | undefined {
	const [stored, setLoading] = useState(() => startLoading(documentId));
	const loading =
		stored.documentId === documentId ? stored : startLoading(documentId);
	const { ranges, opened } = loading;
	const key = documentId === null ? null : historyKey(documentId);
	const client = useConvex();
	const asking = useAsking(key);
	const askingStatus = asking?.status;
	const askedAgain = askingStatus === "asking" ? asking?.requests : undefined;

	const queries = useMemo(() => {
		const requests: RequestForQueries = {};
		if (documentId === null) return requests;
		if (!opened) {
			requests[NEWEST] = {
				query: api.docNodes.newestPosition,
				args: { documentId },
			};
		}
		for (const range of ranges) {
			requests[rangeKey(range)] = {
				query: api.docNodes.listRange,
				args: { documentId, ...range },
			};
		}
		for (const id of Object.keys(askedAgain ?? {})) delete requests[id];
		return requests;
	}, [documentId, opened, ranges, askedAgain]);
	const results: Record<string, Page | number | Error | undefined> =
		useQueries(queries);

	const failures = Object.entries(results).flatMap(([id, result]) =>
		result instanceof Error ? [{ id, error: result }] : [],
	);
	const refused = failures.find(({ error }) => isRefusal(error));
	if (refused) throw refused.error;
	const [failure] = failures;

	const covered = useMemo(() => {
		const { nodes, ranges: next } = coverHistory(
			ranges,
			(range) => answered(results[rangeKey(range)] as Page | Error | undefined),
			opened ? 0 : answered(results[NEWEST] as number | Error | undefined),
		);
		return {
			ranges: next,
			nodes: nodes && [
				...new Map(nodes.map((node) => [node.nodeId, node])).values(),
			],
		};
	}, [opened, ranges, results]);

	const lastComplete = useRef<StoredNode[] | undefined>(undefined);
	if (stored !== loading) lastComplete.current = undefined;
	if (documentId !== null && covered.nodes) {
		lastComplete.current = covered.nodes;
	}

	const failedRef = useRef({ client, queries, failures });
	failedRef.current = { client, queries, failures };
	const hasFailed = failure !== undefined;
	const isRecovered = Object.keys(asking?.requests ?? {}).every(
		(id) => !(id in queries) || results[id] !== undefined,
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new answer can fail the same way as the last one
	useEffect(() => {
		if (key === null) return;
		const { client, queries, failures } = failedRef.current;
		const [first] = failures;
		if (first) {
			const requests = Object.fromEntries(
				failures.flatMap(({ id }) => {
					const request = queries[id];
					return request ? [[id, request]] : [];
				}),
			);
			reportFailure(key, { client, requests, error: first.error });
		} else if (isRecovered) reportAnswer(key);
	}, [key, askingStatus, hasFailed, isRecovered]);

	useEffect(() => {
		if (key !== null) return () => stopAsking(key);
	}, [key]);

	const nextOpened = opened || (documentId !== null && covered.nodes !== null);
	const nodes = lastComplete.current;
	const isHeadSettled =
		loading.isHeadSettled ||
		(headNodeId !== undefined &&
			Boolean(nodes?.some(({ nodeId }) => nodeId === headNodeId)));
	const isLegacy = nodes?.length === 0;
	const isHeadMissing =
		covered.nodes !== null &&
		headNodeId !== undefined &&
		!isHeadSettled &&
		!isLegacy;
	useEffect(() => {
		if (!isHeadMissing || !headNodeId) return;
		const timer = setTimeout(() => {
			setLoading((now) =>
				now.documentId === documentId ? { ...now, isHeadSettled: true } : now,
			);
		}, HEAD_WAIT_MS);
		return () => clearTimeout(timer);
	}, [documentId, headNodeId, isHeadMissing]);

	if (
		stored !== loading ||
		covered.ranges !== ranges ||
		nextOpened !== opened ||
		isHeadSettled !== loading.isHeadSettled
	) {
		setLoading({
			documentId,
			ranges: covered.ranges,
			opened: nextOpened,
			isHeadSettled,
		});
	}

	return isHeadSettled || isLegacy ? nodes : undefined;
}
