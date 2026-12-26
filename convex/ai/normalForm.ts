"use node";

import { v } from "convex/values";
import { normalizeMarkdown } from "../../lib/markdown/normalize";
import { internalAction } from "../_generated/server";

export const read = internalAction({
	args: { markdown: v.string() },
	returns: v.string(),
	handler: async (_ctx, { markdown }) => normalizeMarkdown(markdown),
});
