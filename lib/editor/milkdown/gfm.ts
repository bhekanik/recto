import { gfm, tableSchema } from "@milkdown/preset-gfm";

const tableWithOptionalRows = tableSchema.extendSchema((previous) => (ctx) => ({
	...previous(ctx),
	content: "table_header_row table_row*",
}));

export const canonicalGfm = [...gfm, ...tableWithOptionalRows];
