import type { GenericMutationCtx, GenericQueryCtx } from "convex/server";
import type { DataModel } from "./_generated/dataModel";

const QUERY_RESERVE = 64;

export async function hasReadRoom(
	ctx: GenericQueryCtx<DataModel> | GenericMutationCtx<DataModel>,
	reserveBytes: number,
): Promise<boolean> {
	const { bytesRead, databaseQueries } = await ctx.meta.getTransactionMetrics();
	return (
		bytesRead.remaining > reserveBytes &&
		databaseQueries.remaining > QUERY_RESERVE
	);
}
