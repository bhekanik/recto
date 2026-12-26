"use client";

import { type RequestForQueries, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useMemo, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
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
};

const NEWEST = "newest";

function settled<Value>(result: Value | Error | undefined): Value | undefined {
	if (result instanceof Error) throw result;
	return result;
}

export function useHistoryNodes(
	documentId: Id<"documents"> | null,
): StoredNode[] | undefined {
	const [stored, setLoading] = useState<Loading>({
		documentId,
		ranges: OPENING_RANGES,
		opened: false,
	});
	const loading =
		stored.documentId === documentId
			? stored
			: { documentId, ranges: OPENING_RANGES, opened: false };
	const { ranges, opened } = loading;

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
		return requests;
	}, [documentId, opened, ranges]);
	const results = useQueries(queries);

	const covered = useMemo(() => {
		const { nodes, ranges: next } = coverHistory(
			ranges,
			(range) => settled<Page>(results[rangeKey(range)]),
			opened ? 0 : settled<number>(results[NEWEST]),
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

	const nextOpened = opened || (documentId !== null && covered.nodes !== null);
	if (
		stored !== loading ||
		covered.ranges !== ranges ||
		nextOpened !== opened
	) {
		setLoading({ documentId, ranges: covered.ranges, opened: nextOpened });
	}

	return lastComplete.current;
}
