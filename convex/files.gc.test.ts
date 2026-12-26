import { convexTest, type TestConvex } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computePatch, encodePatch } from "../lib/history/patch";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { nodeTokens } from "./nodeReferences";
import schema from "./schema";
import { extractStorageTokens } from "./storageTokens";

// Explicit module map for convex-test (mirrors lib/review/access.test.ts).
// Keys must include a "_generated" path so convex-test can locate the
// function-bundle root (it splits a key on "_generated"). Relative imports —
// this file lives inside convex/, and the convex tsconfig (used by
// `convex codegen`) has no "@/*" path alias.
const modules: Record<string, () => Promise<unknown>> = {
	"./schema.ts": () => import("./schema"),
	"./documents.ts": () => import("./documents"),
	"./docNodes.ts": () => import("./docNodes"),
	"./documentCleanup.ts": () => import("./documentCleanup"),
	"./migrations.ts": () => import("./migrations"),
	"./review.ts": () => import("./review"),
	"./ai/runs.ts": () => import("./ai/runs"),
	"./ai/limits.ts": () => import("./ai/limits"),
	"./accountGuard.ts": () => import("./accountGuard"),
	"./accountPurge.ts": () => import("./accountPurge"),
	"./blobReferences.ts": () => import("./blobReferences"),
	"./storageTokens.ts": () => import("./storageTokens"),
	"./sweepRuns.ts": () => import("./sweepRuns"),
	"./overflow.ts": () => import("./overflow"),
	"./files.ts": () => import("./files"),
	"./_generated/api.js": () => import("./_generated/api"),
	"./_generated/server.js": () => import("./_generated/server"),
};

const OWNER = { subject: "owner-user", email: "owner@example.com" };

/**
 * Markdown image reference around the REAL served URL (from ctx.storage.getUrl)
 * — the exact string the client inserts (lib/editor/image-upload.ts). Never
 * hand-build the URL from the doc id: in production the served URL embeds a
 * storage UUID distinct from the `_storage` document id, and the sweep resolves
 * URLs via the same getUrl API this exercises.
 */
function imageMarkdown(url: string): string {
	return `![pic](${url})`;
}

async function sweep(
	t: TestConvex<typeof schema>,
	args: { graceMs?: number } = { graceMs: 0 },
): Promise<void> {
	vi.useFakeTimers();
	vi.advanceTimersByTime(5);
	await t.mutation(internal.files.orphanSweep, args);
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	vi.useRealTimers();
}

async function storeImage(t: TestConvex<typeof schema>) {
	return await t.run(async (ctx) => {
		const id = await ctx.storage.store(new Blob([crypto.randomUUID()]));
		const url = await ctx.storage.getUrl(id);
		if (!url) throw new Error("expected a servable URL for stored blob");
		return { id, url };
	});
}

const exists = (t: TestConvex<typeof schema>, id: Id<"_storage">) =>
	t.run(async (ctx) => (await ctx.db.system.get(id)) !== null);

const openRun = (t: TestConvex<typeof schema>) =>
	t.run(async (ctx) => {
		const row = await ctx.db.query("migrationProgress").first();
		return (JSON.parse(String(row?.cursor)) as { run: string }).run;
	});

async function indexAll(t: TestConvex<typeof schema>): Promise<string> {
	vi.useFakeTimers();
	vi.advanceTimersByTime(5);
	await t.mutation(internal.files.orphanSweep, { graceMs: 0 });
	const run = await openRun(t);
	await t.action(internal.files.markNext, { run });
	await t.mutation(internal.files.advanceMark, {
		run,
		cursor: "",
		last: true,
		complete: true,
	});
	return run;
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("plan 013 — document delete GC", () => {
	it("documents.remove cascades docChunks", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);

		const { documentId } = await owner.mutation(api.documents.create, {
			title: "Draft",
		});

		await t.run(async (ctx) => {
			await ctx.db.insert("docChunks", {
				userId: OWNER.subject,
				documentId,
				charStart: 0,
				charEnd: 5,
				text: "alpha",
				embedding: new Array(1536).fill(0),
				embeddedNodeId: "node-1",
				updatedAt: Date.now(),
			});
			await ctx.db.insert("docChunks", {
				userId: OWNER.subject,
				documentId,
				charStart: 5,
				charEnd: 10,
				text: "bravo",
				embedding: new Array(1536).fill(0.5),
				embeddedNodeId: "node-1",
				updatedAt: Date.now(),
			});
		});

		await owner.mutation(api.documents.remove, { documentId });

		let cleanup = await t.mutation(internal.documentCleanup.run, {
			documentId,
		});
		for (let attempt = 0; attempt < 4 && !cleanup.done; attempt += 1) {
			cleanup = await t.mutation(internal.documentCleanup.run, { documentId });
		}
		const remaining = await t.run(async (ctx) => ({
			chunks: await ctx.db
				.query("docChunks")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
			job: await ctx.db
				.query("aiDocumentDeletions")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.unique(),
		}));
		expect(remaining).toEqual({ chunks: [], job: null });
	});

	it("hides a large document first and drains its graph in bounded passes", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const { documentId } = await owner.mutation(api.documents.create, {
			title: "Large draft",
		});
		await t.run(async (ctx) => {
			for (let index = 0; index < 130; index += 1) {
				await ctx.db.insert("versions", {
					documentId,
					nodeId: `node-${index}`,
					label: `Version ${index}`,
					kind: "auto",
					createdAt: index + 1,
				});
				await ctx.db.insert("docChunks", {
					userId: OWNER.subject,
					documentId,
					charStart: index,
					charEnd: index + 1,
					text: `${index}`,
					embedding: new Array(1536).fill(0),
					embeddedNodeId: "old",
					updatedAt: index + 1,
				});
			}
		});

		await owner.mutation(api.documents.remove, { documentId });
		const hidden = await t.run(async (ctx) => ({
			document: await ctx.db.get(documentId),
			job: await ctx.db
				.query("aiDocumentDeletions")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.unique(),
			versions: await ctx.db
				.query("versions")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
		}));
		expect(hidden.document).toBeNull();
		expect(hidden.job).not.toBeNull();
		expect(hidden.versions).toHaveLength(130);

		const first = await t.mutation(internal.documentCleanup.run, {
			documentId,
		});
		expect(first).toEqual({ done: false, deleted: 64 });
		const second = await t.mutation(internal.documentCleanup.run, {
			documentId,
		});
		expect(second).toEqual({ done: false, deleted: 64 });

		let result = second;
		for (let attempt = 0; attempt < 10 && !result.done; attempt += 1) {
			result = await t.mutation(internal.documentCleanup.run, { documentId });
		}
		expect(result.done).toBe(true);
		const remaining = await t.run(async (ctx) => ({
			versions: await ctx.db
				.query("versions")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
			chunks: await ctx.db
				.query("docChunks")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
			job: await ctx.db
				.query("aiDocumentDeletions")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.unique(),
		}));
		expect(remaining).toEqual({ versions: [], chunks: [], job: null });
	});

	it("account deletion finishes an already-hidden document cleanup job", async () => {
		vi.useFakeTimers();
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const { documentId } = await owner.mutation(api.documents.create, {
			title: "Delete twice",
		});
		await t.run(async (ctx) => {
			for (let index = 0; index < 70; index += 1) {
				await ctx.db.insert("docChunks", {
					userId: OWNER.subject,
					documentId,
					charStart: index,
					charEnd: index + 1,
					text: `${index}`,
					embedding: new Array(1536).fill(0),
					embeddedNodeId: "old",
					updatedAt: index + 1,
				});
			}
		});
		await owner.mutation(api.documents.remove, { documentId });

		let purge = await t.mutation(internal.accountPurge.purgeData, {
			userId: OWNER.subject,
		});
		expect(purge.deleted).toBeGreaterThan(0);
		expect(purge.done).toBe(false);
		for (let attempt = 0; attempt < 8 && !purge.done; attempt += 1) {
			purge = await t.mutation(internal.accountPurge.purgeData, {
				userId: OWNER.subject,
			});
		}
		const remaining = await t.run(async (ctx) => ({
			chunks: await ctx.db
				.query("docChunks")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.collect(),
			job: await ctx.db
				.query("aiDocumentDeletions")
				.withIndex("by_document", (q) => q.eq("documentId", documentId))
				.unique(),
		}));
		expect(remaining).toEqual({ chunks: [], job: null });
	});

	it("orphanSweep keeps a blob referenced in live document markdown", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);

		const { documentId } = await owner.mutation(api.documents.create, {
			title: "With image",
		});
		const storageId = await t.run(async (ctx) =>
			ctx.storage.store(new Blob(["image-bytes"])),
		);
		await t.run(async (ctx) => {
			const url = await ctx.storage.getUrl(storageId);
			if (!url) throw new Error("expected a servable URL for stored blob");
			await ctx.db.patch(documentId, { markdown: imageMarkdown(url) });
		});

		await sweep(t);

		expect(await exists(t, storageId)).toBe(true);
	});

	it("orphanSweep keeps blobs referenced only in docNodes history (snapshot or patch)", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);

		// Live markdown stays "" — references exist only in history rows.
		const { documentId } = await owner.mutation(api.documents.create, {
			title: "History only",
		});
		const snapshotRefId = await t.run(async (ctx) =>
			ctx.storage.store(new Blob(["snapshot-referenced"])),
		);
		const patchRefId = await t.run(async (ctx) =>
			ctx.storage.store(new Blob(["patch-referenced"])),
		);
		await t.run(async (ctx) => {
			const snapshotUrl = await ctx.storage.getUrl(snapshotRefId);
			const patchUrl = await ctx.storage.getUrl(patchRefId);
			if (!snapshotUrl || !patchUrl)
				throw new Error("expected servable URLs for stored blobs");
			await ctx.db.insert("docNodes", {
				documentId,
				nodeId: "node-snapshot",
				parentNodeId: null,
				patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
				snapshot: imageMarkdown(snapshotUrl),
				selection: null,
				origin: "test",
				createdAt: Date.now(),
			});
			await ctx.db.insert("docNodes", {
				documentId,
				nodeId: "node-patch",
				parentNodeId: "node-snapshot",
				patch: JSON.stringify({
					from: 0,
					to: 0,
					insert: imageMarkdown(patchUrl),
				}),
				selection: null,
				origin: "test",
				createdAt: Date.now(),
			});
		});

		await sweep(t);

		expect(await exists(t, snapshotRefId)).toBe(true);
		expect(await exists(t, patchRefId)).toBe(true);
	});

	it("orphanSweep deletes an unreferenced blob older than the grace window", async () => {
		const t = convexTest(schema, modules);

		const storageId = await t.run(async (ctx) =>
			ctx.storage.store(new Blob(["orphan"])),
		);

		await sweep(t);

		expect(await exists(t, storageId)).toBe(false);
	});

	it("orphanSweep keeps an unreferenced blob still within the grace window", async () => {
		const t = convexTest(schema, modules);

		const storageId = await t.run(async (ctx) =>
			ctx.storage.store(new Blob(["fresh-orphan"])),
		);

		// Default 24h grace window — freshly stored file must survive.
		await sweep(t, {});

		expect(await exists(t, storageId)).toBe(true);
	});

	it("orphanSweep keeps images used only in Overflow, in alternatives, or across a split patch", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const { documentId, rootNodeId } = await owner.mutation(
			api.documents.create,
			{ title: "Hidden references" },
		);
		const overflow = await storeImage(t);
		const alternative = await storeImage(t);
		const split = await storeImage(t);
		const unused = await storeImage(t);
		const full = imageMarkdown(split.url);
		const cut = full.length - 9;
		await t.run(async (ctx) => {
			await ctx.db.patch(documentId, {
				overflowMarkdown: imageMarkdown(overflow.url),
			});
			const node = {
				documentId,
				selection: null,
				origin: "test",
				createdAt: Date.now(),
			};
			await ctx.db.insert("docNodes", {
				...node,
				nodeId: "before",
				parentNodeId: rootNodeId,
				patch: JSON.stringify({ from: 0, to: 0, insert: full.slice(cut) }),
				writing: JSON.stringify({
					text: imageMarkdown(alternative.url),
				}).replaceAll("/", "\\/"),
			});
			await ctx.db.insert("docNodes", {
				...node,
				nodeId: "after",
				parentNodeId: "before",
				patch: JSON.stringify({ from: 0, to: 0, insert: full.slice(0, cut) }),
			});
		});

		await sweep(t);

		expect(await exists(t, overflow.id)).toBe(true);
		expect(await exists(t, alternative.id)).toBe(true);
		expect(await exists(t, split.id)).toBe(true);
		expect(await exists(t, unused.id)).toBe(false);
	});

	it("orphanSweep keeps an image referenced after its documents were indexed", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const { documentId } = await owner.mutation(api.documents.create, {
			title: "Late reference",
		});
		const image = await storeImage(t);
		const run = await indexAll(t);

		await owner.mutation(api.overflow.save, {
			documentId,
			markdown: imageMarkdown(image.url),
			expectedRevision: 0,
			clientMutationId: "late",
		});
		await t.mutation(internal.files.sweepFiles, { run });

		expect(await exists(t, image.id)).toBe(true);
	});

	it.each([
		"commitEdit",
		"diverged commitEdit",
		"append",
		"reviewerAppend",
	])("orphanSweep keeps an image that %s swapped in after the history was indexed", async (path) => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const { documentId, rootNodeId } = await owner.mutation(
			api.documents.create,
			{ title: "Swapped" },
		);
		const first = await storeImage(t);
		const second = await storeImage(t);
		const before = imageMarkdown(first.url);
		const after = imageMarkdown(second.url);
		const node = (nodeId: string, parentNodeId: string, patch: string) => ({
			nodeId,
			parentNodeId,
			patch,
			selection: null,
			origin: "test",
			createdAt: Date.now(),
		});
		const commit = (
			edit: ReturnType<typeof node>,
			markdown: string,
		): Promise<{ committed: boolean }> =>
			owner.mutation(api.documents.commitEdit, {
				documentId,
				node: edit,
				markdown,
				wordCount: 1,
				expectedHeadNodeId: edit.parentNodeId,
				clientMutationId: edit.nodeId,
			});
		await commit(
			node("n1", rootNodeId, encodePatch(computePatch("", before))),
			before,
		);
		if (path === "diverged commitEdit") {
			const longer = `${before}\nmore`;
			await commit(
				node("other", "n1", encodePatch(computePatch(before, longer))),
				longer,
			);
		}
		await t.run(async (ctx) => {
			await ctx.db.insert("documentShares", {
				documentId,
				ownerUserId: OWNER.subject,
				granteeEmail: "reviewer@example.com",
				granteeUserId: "reviewer",
				role: "suggester",
				createdAt: Date.now(),
			});
		});
		const run = await indexAll(t);

		const edit = node("n2", "n1", encodePatch(computePatch(before, after)));
		expect(edit.patch).not.toContain("/api/storage/");
		if (path === "append") {
			await owner.mutation(api.docNodes.append, { documentId, ...edit });
		} else if (path === "reviewerAppend") {
			const { origin: _, ...suggestion } = edit;
			await t
				.withIdentity({ subject: "reviewer", email: "reviewer@example.com" })
				.mutation(api.review.reviewerAppend, { documentId, ...suggestion });
		} else {
			const { committed } = await commit(edit, after);
			expect(committed).toBe(path === "commitEdit");
			await owner.mutation(api.documents.updateCurrentNodeId, {
				documentId,
				currentNodeId: "n1",
				markdown: before,
				wordCount: 1,
				updatedAt: Date.now() + 1000,
			});
		}
		await t.mutation(internal.files.sweepFiles, { run });

		expect(await exists(t, second.id)).toBe(true);
	});

	it("orphanSweep deletes nothing when the parent of a stored orphan row arrives later", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const { documentId, rootNodeId } = await owner.mutation(
			api.documents.create,
			{ title: "Out of order" },
		);
		const image = await storeImage(t);
		const full = imageMarkdown(image.url);
		const cut = full.length - 9;
		const append = (
			nodeId: string,
			parentNodeId: string,
			from: number,
			insert: string,
		) =>
			owner.mutation(api.docNodes.append, {
				documentId,
				nodeId,
				parentNodeId,
				patch: encodePatch({ from, to: from, insert }),
				selection: null,
				origin: "test",
				createdAt: Date.now(),
			});
		await expect(
			append("child", "parent", cut, full.slice(cut)),
		).rejects.toMatchObject({ data: { code: "unknown_node" } });
		await t.run(async (ctx) => {
			await ctx.db.insert("docNodes", {
				documentId,
				nodeId: "child",
				parentNodeId: "parent",
				patch: encodePatch({ from: cut, to: cut, insert: full.slice(cut) }),
				selection: null,
				origin: "test",
				createdAt: Date.now(),
			});
		});
		const run = await indexAll(t);

		await append("parent", rootNodeId, 0, full.slice(0, cut));
		await t.mutation(internal.files.sweepFiles, { run });

		expect(await exists(t, image.id)).toBe(true);
		expect(errors).toHaveBeenCalledWith(
			"orphanSweep: history not indexed",
			documentId,
			expect.any(Error),
		);
	});

	it("orphanSweep keeps an image completed by a deletion sent with other text", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const { documentId, rootNodeId } = await owner.mutation(
			api.documents.create,
			{ title: "Joined by a deletion" },
		);
		const image = await storeImage(t);
		const full = imageMarkdown(image.url);
		const cut = full.length - 9;
		const broken = `${full.slice(0, cut)}~~${full.slice(cut)}`;
		const commit = (
			nodeId: string,
			parentNodeId: string,
			patch: string,
			markdown: string,
		) =>
			owner.mutation(api.documents.commitEdit, {
				documentId,
				node: {
					nodeId,
					parentNodeId,
					patch,
					selection: null,
					origin: "test",
					createdAt: Date.now(),
				},
				markdown,
				wordCount: 1,
				expectedHeadNodeId: parentNodeId,
				clientMutationId: nodeId,
			});
		await commit(
			"n1",
			rootNodeId,
			encodePatch(computePatch("", broken)),
			broken,
		);
		const run = await indexAll(t);

		await commit("n2", "n1", encodePatch(computePatch(broken, full)), "");
		await t.mutation(internal.files.sweepFiles, { run });

		expect(await exists(t, image.id)).toBe(true);
	});

	it("orphanSweep deletes nothing after the backfill rewrites the index mid-run", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { documentId, rootNodeId } = await owner.mutation(
			api.documents.create,
			{ title: "Backfilled" },
		);
		const image = await storeImage(t);
		const full = imageMarkdown(image.url);
		const cut = full.length - 9;
		for (const [nodeId, parentNodeId, from, insert] of [
			["half", rootNodeId, 0, full.slice(0, cut)],
			["whole", "half", cut, full.slice(cut)],
		] as const) {
			await owner.mutation(api.docNodes.append, {
				documentId,
				nodeId,
				parentNodeId,
				patch: encodePatch({ from, to: from, insert }),
				selection: null,
				origin: "test",
				createdAt: Date.now(),
			});
		}
		const run = await indexAll(t);

		await t.mutation(internal.migrations.scanNodeRefs, {});
		await t.mutation(internal.files.sweepFiles, { run });

		expect(await exists(t, image.id)).toBe(true);
	});

	it("orphanSweep rebuilds a branch point whose text it no longer holds", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const { documentId } = await owner.mutation(api.documents.create, {
			title: "Wide history",
		});
		const image = await storeImage(t);
		const unused = await storeImage(t);
		const full = imageMarkdown(image.url);
		const cut = full.length - 9;
		await t.run(async (ctx) => {
			const insert = (
				nodeId: string,
				parentNodeId: string | null,
				patch: string,
				snapshot?: string,
			) =>
				ctx.db.insert("docNodes", {
					documentId,
					nodeId,
					parentNodeId,
					patch,
					snapshot,
					selection: null,
					origin: "test",
					createdAt: Date.now(),
				});
			const start = encodePatch({ from: 0, to: 0, insert: full.slice(0, cut) });
			await insert("base", null, "", "tail");
			await insert("early", "base", start);
			for (let i = 0; i < 8; i += 1) {
				await insert(`wide-${i}`, null, "", `${i}`.repeat(900_000));
			}
			await insert(
				"late",
				"early",
				encodePatch({ from: cut, to: cut, insert: full.slice(cut) }),
			);
		});

		await sweep(t);

		expect(await exists(t, image.id)).toBe(true);
		expect(await exists(t, unused.id)).toBe(false);
	});

	it("orphanSweep keeps every file a skipped history could use and sweeps the newer ones", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { documentId } = await owner.mutation(api.documents.create, {
			title: "Broken history",
		});
		const shared = await storeImage(t);
		const full = imageMarkdown(shared.url);
		const cut = full.length - 9;
		await t.run(async (ctx) => {
			await ctx.db.insert("blobs", {
				storageId: shared.id,
				ownerUserId: "another-user",
				kind: "upload",
				createdAt: Date.now(),
			});
			await ctx.db.insert("docNodes", {
				documentId,
				nodeId: "half",
				parentNodeId: "missing",
				patch: encodePatch({ from: cut, to: cut, insert: full.slice(cut) }),
				selection: null,
				origin: "test",
				createdAt: 0,
			});
		});
		const newer = await storeImage(t);

		await sweep(t);

		expect(await exists(t, shared.id)).toBe(true);
		expect(await exists(t, newer.id)).toBe(false);
		const run = await t.run((ctx) => ctx.db.query("migrationProgress").first());
		expect(run?.done).toBe(true);
		expect(JSON.parse(String(run?.cursor))).toMatchObject({ skipped: 1 });
	});

	it("orphanSweep skips a document that stops it twice and still indexes the rest", async () => {
		const t = convexTest(schema, modules);
		const owner = t.withIdentity(OWNER);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const { documentId } = await owner.mutation(api.documents.create, {
			title: "Fatal",
		});
		const other = await owner.mutation(api.documents.create, { title: "Fine" });
		const image = await storeImage(t);
		const unused = await storeImage(t);
		await t.run(async (ctx) => {
			await ctx.db.patch(other.documentId, {
				markdown: imageMarkdown(image.url),
			});
		});
		vi.useFakeTimers();
		vi.advanceTimersByTime(5);
		await t.mutation(internal.files.orphanSweep, { graceMs: 0 });
		vi.clearAllTimers();
		for (let attempt = 0; attempt < 2; attempt += 1) {
			const claim = await t.mutation(internal.files.claimMark, {
				run: await openRun(t),
			});
			expect(claim?.documentId).toBe(documentId);
			vi.advanceTimersByTime(61 * 60 * 1000);
			const resumed = await t.mutation(internal.files.resumeOrphanSweep, {});
			expect(resumed).toEqual({ started: true });
			if (attempt === 0) vi.clearAllTimers();
		}
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		const state = await t.run(async (ctx) => ({
			run: await ctx.db.query("migrationProgress").first(),
			references: await ctx.db.query("blobRefSources").collect(),
		}));
		expect(state.run?.done).toBe(true);
		expect(state.references.map((row) => row.sourceId)).toEqual([
			other.documentId,
		]);
		expect(await exists(t, image.id)).toBe(true);
		expect(await exists(t, unused.id)).toBe(false);
		expect(errors).toHaveBeenCalledWith(
			"orphanSweep: history skipped after 2 stopped attempts",
			documentId,
		);
		vi.useRealTimers();
		expect(await t.mutation(internal.files.resumeOrphanSweep, {})).toEqual({
			started: false,
		});
	});

	it("orphanSweep starts afresh over a state row it cannot read", async () => {
		const t = convexTest(schema, modules);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const unused = await storeImage(t);
		await t.run(async (ctx) => {
			await ctx.db.insert("migrationProgress", {
				name: "orphanSweep",
				cursor: "not json",
				done: false,
				updatedAt: Date.now(),
			});
		});

		await sweep(t);

		expect(await exists(t, unused.id)).toBe(false);
		expect(errors).toHaveBeenCalledOnce();
	});
});

const ID = "43175506-9a3b-4c5d-8e7f-1234567890ab";
const BARE = "kg2aaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

it.each([
	["JSON \\u002f", `{"text":"x\\u002fapi\\u002fstorage\\u002f${ID}"}`, ID],
	["a Markdown escape", `![p](/api/storage/${ID.replace("-", "\\-")})`, ID],
	[
		"a Markdown escape inside JSON",
		JSON.stringify({ text: `/api/storage/${ID.replace("-", "\\-")}` }),
		ID,
	],
	["a decimal reference", `![p](/api/storage/${ID.replace("-", "&#45;")})`, ID],
	["hex references", `![p](/api&#x2F;storage&#X2f;${ID})`, ID],
	["a named reference", `![p](/api&sol;storage/${ID})`, ID],
	[
		"a reference and an escape inside JSON",
		JSON.stringify({
			text: `/api/storage/${ID.replace("-", "\\-").replace("4c5d-", "4c5d&#45;")}`,
		}).replaceAll("&", "\\u0026"),
		ID,
	],
	["percent codes", `![p](/api/%73torage/${ID.replace("-", "%2D")})`, ID],
	["an impossible reference", `&#9999999; /api/storage/${ID}`, ID],
	["emphasis", `_https://x.convex.cloud/api/storage/${ID}_`, ID],
	["a bare id after a JSON escape", JSON.stringify({ a: `b\n${BARE}` }), BARE],
])("finds a stored file written with %s", (_, text, token) => {
	expect(extractStorageTokens(text)).toContain(token);
});

it("indexes a stored file whose longest spelling was finished at one end", () => {
	const spelled = [...`/api/storage/${ID}`]
		.map((char) => `&#x${char.charCodeAt(0).toString(16).padStart(6, "0")};`)
		.join("");
	const patch = encodePatch({ from: 0, to: 0, insert: "&" });
	expect(nodeTokens({ patch }, spelled)).toContain(ID);
});
