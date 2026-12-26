import type { GenericMutationCtx, GenericQueryCtx } from "convex/server";
import type { DataModel } from "./_generated/dataModel";

const QUERY_RESERVE = 64;
const ROW_RESERVE = 1_000;

export async function hasReadRoom(
	ctx: GenericQueryCtx<DataModel> | GenericMutationCtx<DataModel>,
	reserveBytes: number,
): Promise<boolean> {
	const { bytesRead, databaseQueries, documentsRead } =
		await ctx.meta.getTransactionMetrics();
	return (
		bytesRead.remaining > reserveBytes &&
		databaseQueries.remaining > QUERY_RESERVE &&
		documentsRead.remaining > ROW_RESERVE
	);
}
