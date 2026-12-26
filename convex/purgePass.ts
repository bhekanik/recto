import type { GenericMutationCtx } from "convex/server";
import type { DataModel, Id, TableNames } from "./_generated/dataModel";
import { MAX_BLOB_REFERENCES_PER_SOURCE } from "./blobReferences";

type MutationCtx = GenericMutationCtx<DataModel>;
type StoredRow = { _id: Id<TableNames> };

const PASS_BYTES = 8 * 1024 * 1024;
const PASS_QUERY_RESERVE = 2 * MAX_BLOB_REFERENCES_PER_SOURCE + 128;

export class PurgePass {
	deleted = 0;
	private readonly ctx: MutationCtx;
	private readonly maxRows: number;

	constructor(ctx: MutationCtx, maxRows: number) {
		this.ctx = ctx;
		this.maxRows = maxRows;
	}

	async hasRoom(): Promise<boolean> {
		if (this.deleted === 0) return true;
		if (this.deleted >= this.maxRows) return false;
		const used = await this.ctx.meta.getTransactionMetrics();
		return (
			used.bytesRead.used < PASS_BYTES &&
			used.bytesWritten.used < PASS_BYTES &&
			used.databaseQueries.remaining > PASS_QUERY_RESERVE
		);
	}

	async drain<Row extends StoredRow>(
		rows: AsyncIterable<Row>,
		remove: (row: Row) => Promise<void> = (row) => this.ctx.db.delete(row._id),
	): Promise<boolean> {
		if (!(await this.hasRoom())) return false;
		for await (const row of rows) {
			await remove(row);
			this.deleted += 1;
			if (!(await this.hasRoom())) return false;
		}
		return true;
	}
}
