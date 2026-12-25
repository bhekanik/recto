type DocumentTally = { baseline: number; last: number };

export type WrittenWords = {
	observe: (documentId: string, count: number, date: string) => void;
	session: (documentId: string) => number;
	day: (date: string) => number;
	days: () => string[];
};

export function createWrittenWords(): WrittenWords {
	const documents = new Map<string, DocumentTally>();
	const days = new Map<string, Map<string, number>>();

	return {
		observe(documentId, count, date) {
			const known = documents.get(documentId);
			if (!known) {
				documents.set(documentId, { baseline: count, last: count });
				return;
			}
			const change = count - known.last;
			if (change === 0) return;
			known.last = count;
			const day = days.get(date) ?? new Map<string, number>();
			day.set(documentId, (day.get(documentId) ?? 0) + change);
			days.set(date, day);
		},
		session(documentId) {
			const known = documents.get(documentId);
			return known ? Math.max(0, known.last - known.baseline) : 0;
		},
		day(date) {
			let total = 0;
			for (const net of days.get(date)?.values() ?? []) {
				total += Math.max(0, net);
			}
			return total;
		},
		days: () => [...days.keys()],
	};
}
