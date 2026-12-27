import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { materializeWriting } from "../lib/writing/state";
import { api } from "./_generated/api";
import { materialize } from "./history";
import { HistoryPath } from "./historyPath";
import schema from "./schema";

const modules: Record<string, () => Promise<unknown>> = {
	"./documents.ts": () => import("./documents"),
	"./docNodes.ts": () => import("./docNodes"),
	"./_generated/api.js": () => import("./_generated/api"),
	"./_generated/server.js": () => import("./_generated/server"),
};

afterEach(() => {
	vi.restoreAllMocks();
});

async function draftOver(webText: string) {
	const t = convexTest(schema, modules);
	const owner = t.withIdentity({ subject: "owner" });
	const { documentId, rootNodeId } = await owner.mutation(
		api.documents.create,
		{ title: "Draft" },
	);
	const write = (nodeId: string, parentNodeId: string, markdown: string) => ({
		documentId,
		node: {
			nodeId,
			parentNodeId,
			patch: JSON.stringify({ from: 0, to: 0, insert: markdown }),
			snapshot: markdown,
			selection: null,
			origin: "mac",
			createdAt: 1,
		},
		markdown,
		wordCount: 1,
		expectedHeadNodeId: parentNodeId,
		clientMutationId: `commit ${nodeId}`,
	});
	const first = await owner.mutation(
		api.documents.commitEdit,
		write("one", rootNodeId, "one"),
	);
	if (!first.committed) throw new Error("the first commit was not accepted");
	const webDraft = await owner.mutation(api.documents.updateMarkdown, {
		documentId,
		markdown: webText,
		wordCount: 1,
		expectedUpdatedAt: first.updatedAt,
		expectedHeadNodeId: "one",
	});
	const nodes = () => owner.query(api.docNodes.listSince, { documentId });
	return {
		t,
		owner,
		documentId,
		rootNodeId,
		write,
		seen: first.updatedAt,
		latest: webDraft.updatedAt,
		pointerRevision: first.pointerRevision,
		nodes,
		kept: async () => {
			const all = await nodes();
			return all
				.filter((n) => n.origin === "server" && n.parentNodeId !== null)
				.map((n) => ({ ...n, text: materialize(n.nodeId, all) }));
		},
		document: () => owner.query(api.documents.get, { documentId }),
	};
}

type Rig = Awaited<ReturnType<typeof draftOver>>;

type Send = (
	rig: Rig,
	textSeenAt?: number,
	markdown?: string,
) => Promise<object>;

const writes = {
	commitEdit: (rig, textSeenAt, markdown = "one mac") =>
		rig.owner.mutation(api.documents.commitEdit, {
			...rig.write("two", "one", markdown),
			textSeenAt,
		}),
	updateCurrentNodeId: (rig, textSeenAt, markdown = "") =>
		rig.owner.mutation(api.documents.updateCurrentNodeId, {
			documentId: rig.documentId,
			currentNodeId: rig.rootNodeId,
			markdown,
			wordCount: 0,
			updatedAt: 1,
			expectedPointerRevision: rig.pointerRevision,
			clientMutationId: "move",
			textSeenAt,
		}),
	updateMarkdown: (rig, textSeenAt, markdown = "one mac") =>
		rig.owner.mutation(api.documents.updateMarkdown, {
			documentId: rig.documentId,
			markdown,
			wordCount: 2,
			expectedUpdatedAt: rig.latest,
			expectedHeadNodeId: "one",
			textSeenAt,
		}),
} satisfies Record<string, Send>;

describe.each(Object.entries(writes))("%s over a web draft", (name, send) => {
	it("keeps the draft in the history when the caller had not seen it", async () => {
		const rig = await draftOver("one web");
		await send(rig, rig.seen);
		await send(rig, rig.seen);

		const kept = await rig.kept();
		expect(kept).toMatchObject([
			{ parentNodeId: "one", text: "one web", createdAt: rig.latest },
		]);
		const document = await rig.document();
		expect(document?.markdown).toBe(
			name === "updateCurrentNodeId" ? "" : "one mac",
		);
		expect(document?.currentNodeId).not.toBe(kept[0]?.nodeId);
	});

	it("keeps nothing for a caller that saw the draft, or that says nothing", async () => {
		const open = vi.spyOn(HistoryPath, "open");
		for (const sawDraft of [true, false]) {
			const rig = await draftOver("one web");
			await send(rig, sawDraft ? rig.latest : undefined);
			expect(await rig.kept()).toEqual([]);
		}
		expect(open).not.toHaveBeenCalled();
	});

	it("keeps nothing when no text is lost", async () => {
		const sameText = await draftOver("one web");
		await send(sameText, sameText.seen, "one web");
		expect(await sameText.kept()).toEqual([]);

		const headText = await draftOver("one");
		await send(headText, headText.seen);
		expect(await headText.kept()).toEqual([]);
	});

	it("does not trust a text without the stamp of the head", async () => {
		const rig = await draftOver("one web");
		await rig.t.run((ctx) =>
			ctx.db.patch(rig.documentId, { markdownHeadNodeId: undefined }),
		);
		await send(rig, rig.seen);
		expect(await rig.kept()).toEqual([]);
	});
});

describe.each(Object.entries(writes))("%s after a rename", (_name, send) => {
	async function renamed(rig: Rig, title = "New name"): Promise<Rig> {
		const { owner, documentId } = rig;
		await owner.mutation(api.documents.rename, { documentId, title });
		const document = await rig.document();
		return { ...rig, latest: document?.updatedAt ?? 0 };
	}

	it("keeps nothing for a caller that saw the text before it", async () => {
		const rig = await draftOver("one web");
		await send(await renamed(await renamed(rig), "Newer name"), rig.latest);
		expect(await rig.kept()).toEqual([]);
	});

	it("keeps text that the caller had not seen, with the time it was saved", async () => {
		const rig = await draftOver("one web");
		await send(await renamed(await renamed(rig), "Newer name"), rig.seen);
		expect(await rig.kept()).toMatchObject([
			{ text: "one web", createdAt: rig.latest },
		]);
	});

	it("keeps newer text that was saved after it", async () => {
		const rig = await draftOver("one web");
		const after = await renamed(rig);
		const newer = await rig.owner.mutation(api.documents.updateMarkdown, {
			documentId: rig.documentId,
			markdown: "one web more",
			wordCount: 3,
			expectedUpdatedAt: after.latest,
			expectedHeadNodeId: "one",
		});
		await send({ ...rig, latest: newer.updatedAt }, rig.latest);
		expect(await rig.kept()).toMatchObject([
			{ text: "one web more", createdAt: newer.updatedAt },
		]);
	});
});

it("refuses an edit that names itself as its parent, and keeps no draft for it", async () => {
	const rig = await draftOver("one web");
	for (const nodeId of ["one", "new"]) {
		for (const clientMutationId of ["first", "again"]) {
			await expect(
				rig.owner.mutation(api.documents.commitEdit, {
					...rig.write(nodeId, nodeId, "one mac"),
					clientMutationId,
					textSeenAt: rig.seen,
				}),
			).rejects.toMatchObject({ data: { code: "invalid_argument" } });
		}
	}
	expect(await rig.kept()).toEqual([]);
	expect(await rig.nodes()).toHaveLength(2);
	expect((await rig.document())?.markdown).toBe("one web");
});

it("never stores a client's edit as a draft that the server kept", async () => {
	const rig = await draftOver("one web");
	const { documentId, owner } = rig;
	const edit = rig.write("two", "one", "one mac");
	await owner.mutation(api.documents.commitEdit, {
		...edit,
		node: { ...edit.node, origin: "server" },
	});
	await owner.mutation(api.docNodes.append, {
		documentId,
		...edit.node,
		nodeId: "three",
		origin: "server",
	});
	expect(await rig.nodes()).toHaveLength(4);
	expect(await rig.kept()).toEqual([]);
});

it("keeps nothing for a write that is refused", async () => {
	const rig = await draftOver("one web");
	const { owner, documentId, seen } = rig;
	await owner.mutation(api.documents.commitEdit, {
		...rig.write("late", rig.rootNodeId, "late"),
		textSeenAt: seen,
	});
	await owner.mutation(api.documents.updateCurrentNodeId, {
		documentId,
		currentNodeId: rig.rootNodeId,
		markdown: "",
		wordCount: 0,
		updatedAt: 1,
		expectedPointerRevision: rig.pointerRevision - 1,
		textSeenAt: seen,
	});
	await owner.mutation(api.documents.updateMarkdown, {
		documentId,
		markdown: "one mac",
		wordCount: 2,
		expectedUpdatedAt: seen,
		expectedHeadNodeId: "one",
		textSeenAt: seen,
	});

	expect(await rig.kept()).toEqual([]);
	expect((await rig.document())?.markdown).toBe("one web");
});

describe("a draft that no patch can hold is stored whole", () => {
	async function keptAfterCommit(rig: Rig) {
		await writes.commitEdit(rig, rig.seen);
		expect((await rig.document())?.markdown).toBe("one mac");
		return rig.kept();
	}

	it("when the text of the head cannot be rebuilt", async () => {
		const rig = await draftOver("one web");
		await rig.t.run(async (ctx) => {
			for await (const node of ctx.db.query("docNodes")) {
				if (node.nodeId === "one") {
					await ctx.db.patch(node._id, {
						parentNodeId: "pruned",
						snapshot: undefined,
					});
				}
			}
		});
		expect(await keptAfterCommit(rig)).toMatchObject([
			{ text: "one web", snapshot: "one web" },
		]);
	});

	it("when the patch is too large", async () => {
		const text = "\n".repeat(500_000);
		const kept = await keptAfterCommit(await draftOver(text));
		expect(kept.map((n) => n.snapshot === text)).toEqual([true]);
	});

	it("without the strike-outs of the text that it replaced", async () => {
		const text = "\n".repeat(500_000);
		const rig = await draftOver(text);
		await rig.t.run(async (ctx) => {
			for await (const node of ctx.db.query("docNodes")) {
				if (node.nodeId === "one") {
					await ctx.db.patch(node._id, {
						writing: JSON.stringify({
							version: 1,
							alternatives: [],
							ghosts: [{ id: "g", location: 0, length: 3 }],
						}),
					});
				}
			}
		});

		const [kept] = await keptAfterCommit(rig);
		const byId = new Map((await rig.nodes()).map((n) => [n.nodeId, n]));
		expect(materializeWriting("one", byId).ghosts).toHaveLength(1);
		expect(materializeWriting(kept?.nodeId ?? "", byId).ghosts).toEqual([]);
	});

	it("when the patch names more files than a node can", async () => {
		const text = Array.from(
			{ length: 300 },
			(_, i) => `/api/storage/file${i}\n `,
		).join("");
		const rig = await draftOver(text);
		expect(await keptAfterCommit(rig)).toMatchObject([{ snapshot: text }]);
	});
});

async function filesOf(rig: Rig, nodeId: string) {
	return await rig.t.run(async (ctx) => {
		const row = await ctx.db
			.query("docNodes")
			.withIndex("by_document_node", (q) =>
				q.eq("documentId", rig.documentId).eq("nodeId", nodeId),
			)
			.unique();
		const source = await ctx.db
			.query("blobRefSources")
			.withIndex("by_source", (q) =>
				q.eq("source", "node").eq("sourceId", row?._id ?? ""),
			)
			.unique();
		return source?.tokens;
	});
}

it("keeps the files that only the replaced draft points at", async () => {
	const rig = await draftOver("one ![](https://x.test/api/storage/only-here)");
	await writes.commitEdit(rig, rig.seen);

	const [kept] = await rig.kept();
	expect(await filesOf(rig, kept?.nodeId ?? "")).toContain("only-here");
});

it("keeps a file that a deletion brought back, after a long history", async () => {
	const rig = await draftOver("![](https://x.test/api/storage/only-here)");
	const steps = 250;
	await rig.t.run(async (ctx) => {
		const node = {
			documentId: rig.documentId,
			patch: JSON.stringify({ from: 0, to: 0, insert: "" }),
			selection: null,
			origin: "mac",
			createdAt: 1,
		};
		for (let step = 0; step < steps; step++) {
			await ctx.db.insert("docNodes", {
				...node,
				nodeId: `step ${step}`,
				parentNodeId: step ? `step ${step - 1}` : rig.rootNodeId,
			});
		}
		for await (const stored of ctx.db.query("docNodes")) {
			if (stored.nodeId !== "one") continue;
			await ctx.db.patch(stored._id, {
				parentNodeId: `step ${steps - 1}`,
				snapshot: undefined,
				patch: JSON.stringify({
					from: 0,
					to: 0,
					insert: "![](https://x.test/api/stor age/only-here)",
				}),
			});
		}
	});
	await writes.commitEdit(rig, rig.seen);

	const [kept] = await rig.kept();
	expect(kept?.snapshot).toBeUndefined();
	expect(await filesOf(rig, kept?.nodeId ?? "")).toContain("only-here");
});
