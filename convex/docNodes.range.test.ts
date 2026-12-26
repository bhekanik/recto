import type { FunctionReturnType } from "convex/server";
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import {
	coverHistory,
	OPENING_RANGES,
	rangeKey,
} from "../lib/history/history-ranges";
import { api } from "./_generated/api";
import schema from "./schema";

const modules: Record<string, () => Promise<unknown>> = {
	"./documents.ts": () => import("./documents"),
	"./docNodes.ts": () => import("./docNodes"),
	"./_generated/api.js": () => import("./_generated/api"),
	"./_generated/server.js": () => import("./_generated/server"),
};
const OWNER = { subject: "owner-user", email: "owner@example.com" };
const OTHER = { subject: "other-user", email: "other@example.com" };
const PATCH = JSON.stringify({ from: 0, to: 0, insert: "a" });

type Page = FunctionReturnType<typeof api.docNodes.listRange>;

describe("docNodes.listRange", () => {
	it("loads a history of several pages and then a node with an old clock", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const { documentId } = await owner.mutation(api.documents.create, {});
		await t.run(async (ctx) => {
			for (let index = 0; index < 1_200; index += 1) {
				await ctx.db.insert("docNodes", {
					documentId,
					nodeId: `n${index}`,
					parentNodeId: index === 0 ? "root" : `n${index - 1}`,
					patch: PATCH,
					snapshot: index === 1_100 ? "x".repeat(40_000) : undefined,
					selection: null,
					origin: "device",
					createdAt: 2_000_000_000_000 + index,
				});
			}
		});

		let ranges = OPENING_RANGES;
		const load = async (newest: number) => {
			const pages = new Map<string, Page>();
			for (;;) {
				for (const range of ranges) {
					if (pages.has(rangeKey(range))) continue;
					const page = await owner.query(api.docNodes.listRange, {
						documentId,
						...range,
					});
					pages.set(rangeKey(range), page);
				}
				const covered = coverHistory(
					ranges,
					(range) => pages.get(rangeKey(range)),
					newest,
				);
				ranges = covered.ranges;
				if (covered.nodes) return { nodes: covered.nodes, pages };
			}
		};

		const newest = await owner.query(api.docNodes.newestPosition, {
			documentId,
		});
		const opened = await load(newest);
		expect(new Set(opened.nodes.map((n) => n.nodeId)).size).toBe(1_201);
		const sizes = [...opened.pages.values()].map((page) => page.nodes.length);
		expect(Math.max(...sizes)).toBeLessThanOrEqual(1_000);

		await owner.mutation(api.docNodes.append, {
			documentId,
			nodeId: "offline",
			parentNodeId: "n3",
			patch: PATCH,
			selection: null,
			origin: "other-device",
			createdAt: 1,
		});
		const open = ranges.at(-1);
		expect(open).toMatchObject({ after: newest, through: null });
		const tail = await owner.query(api.docNodes.listRange, {
			documentId,
			after: newest,
			through: null,
		});
		expect(tail.nodes.map((n) => n.nodeId)).toEqual(["offline"]);
	});

	it("refuses another user before and after the owner row exists", async () => {
		const t = convexTest(schema, modules);
		const { documentId } = await t
			.withIdentity(OWNER)
			.mutation(api.documents.create, {});
		const read = (as: typeof OWNER) =>
			t
				.withIdentity(as)
				.query(api.docNodes.listRange, { documentId, after: 0, through: null });

		await expect(read(OTHER)).rejects.toThrow("Document not found");
		await t.run(async (ctx) => {
			const row = await ctx.db.query("documentOwners").unique();
			if (row) await ctx.db.delete(row._id);
		});
		await expect(read(OTHER)).rejects.toThrow("Document not found");
		expect((await read(OWNER)).nodes).toHaveLength(1);
	});
});
