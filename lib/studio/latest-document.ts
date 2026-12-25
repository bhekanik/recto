const OPTIMISTIC_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;

export function latestDocumentId<Id extends string>(
	documents: readonly { _id: Id; updatedAt: number }[] | undefined,
): Id | null {
	let latest: { _id: Id; updatedAt: number } | null = null;
	for (const doc of documents ?? []) {
		if (OPTIMISTIC_ID.test(doc._id)) continue;
		if (!latest || doc.updatedAt > latest.updatedAt) latest = doc;
	}
	return latest?._id ?? null;
}
