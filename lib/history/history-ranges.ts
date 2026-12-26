export type HistoryRange = { after: number; through: number | null };

export type RangePage<Node> = { nodes: Node[]; next: number | null };

export type HistoryCoverage<Node> = {
	ranges: HistoryRange[];
	nodes: Node[] | null;
};

export const OPENING_RANGES: HistoryRange[] = [{ after: 0, through: null }];

export function rangeKey(range: HistoryRange): string {
	return `${range.after}:${range.through ?? "open"}`;
}

export function coverHistory<Node>(
	ranges: HistoryRange[],
	pageOf: (range: HistoryRange) => RangePage<Node> | undefined,
	newest: number | undefined,
): HistoryCoverage<Node> {
	const missing: HistoryRange[] = [];
	const nodes: Node[] = [];
	let complete = true;
	for (const [index, range] of ranges.entries()) {
		const page = pageOf(range);
		if (!page) {
			complete = false;
			continue;
		}
		nodes.push(...page.nodes);
		const { next } = page;
		if (next === null) continue;
		const following = ranges[index + 1];
		if (following) {
			if (following.after > next) {
				missing.push({ after: next, through: following.after });
			}
		} else if (newest === undefined) {
			complete = false;
		} else if (newest > next) {
			missing.push(
				{ after: next, through: newest },
				{ after: newest, through: null },
			);
		} else {
			missing.push({ after: next, through: null });
		}
	}
	if (missing.length > 0) {
		return {
			ranges: [...ranges, ...missing].sort((a, b) => a.after - b.after),
			nodes: null,
		};
	}
	return { ranges, nodes: complete ? nodes : null };
}
