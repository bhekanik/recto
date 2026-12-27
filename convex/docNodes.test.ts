import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules: Record<string, () => Promise<unknown>> = {
	"./documents.ts": () => import("./documents"),
	"./docNodes.ts": () => import("./docNodes"),
	"./_generated/api.js": () => import("./_generated/api"),
	"./_generated/server.js": () => import("./_generated/server"),
};

it("append refuses an oversized node but still accepts a re-send of a stored one", async () => {
	const t = convexTest(schema, modules);
	const owner = t.withIdentity({ subject: "owner" });
	const { documentId, rootNodeId } = await owner.mutation(
		api.documents.create,
		{ title: "Large" },
	);
	const node = {
		documentId,
		nodeId: "large",
		parentNodeId: rootNodeId,
		patch: JSON.stringify({ from: 0, to: 0, insert: "a".repeat(500_000) }),
		snapshot: "a".repeat(500_000),
		selection: null,
		origin: "mac",
		createdAt: 1,
	};

	await expect(owner.mutation(api.docNodes.append, node)).rejects.toMatchObject(
		{ data: { code: "too_large" } },
	);

	await t.run(async (ctx) => {
		await ctx.db.insert("docNodes", node);
	});
	expect(await owner.mutation(api.docNodes.append, node)).toEqual({
		nodeId: "large",
		duplicate: true,
	});
});

it("append refuses a node that is its own parent", async () => {
	const t = convexTest(schema, modules);
	const owner = t.withIdentity({ subject: "owner" });
	const { documentId } = await owner.mutation(api.documents.create, {});
	const node = {
		documentId,
		nodeId: "loop",
		parentNodeId: "loop",
		patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
		selection: null,
		origin: "mac",
		createdAt: 1,
	};
	for (const snapshot of ["Its text", undefined]) {
		await expect(
			owner.mutation(api.docNodes.append, { ...node, snapshot }),
		).rejects.toMatchObject({ data: { code: "invalid_argument" } });
	}
	const nodes = await t.run((ctx) => ctx.db.query("docNodes").collect());
	expect(nodes).toHaveLength(1);
});
