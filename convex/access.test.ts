import type { FunctionReference } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import {
	type Backend,
	COMMENTER,
	comment,
	convexModules,
	createDraft,
	limitedBackend,
	OWNER,
	STRANGER,
	SUGGESTER,
} from "./backend.testing";

const SECRET = "OWNERSECRETTEXT";
const TEXT = `${SECRET} pay account 111.`;
const VECTOR = new Array(1536).fill(0.1);

const OUTCOMES: Record<string, string> = {
	refused: "not allowed, because of who is asking",
	stopped: "allowed to ask, then stopped by setup, consent or input",
	empty: "null or an empty list",
	ok: "done, with none of the owner's text in the answer",
	reads: "the answer has the owner's text",
	writes: "the owner's rows changed",
	"reads+writes": "both",
};

const EXPECTED = `
function                          nobody     stranger   commenter  suggester  owner
account.deleteEverything          refused    stopped    stopped    stopped    stopped
ai/consent.accept                 refused    ok         ok         ok         ok
ai/consent.get                    refused    ok         ok         ok         ok
ai/consent.revoke                 refused    empty      empty      empty      empty
ai/credentials.beginOAuth         refused    stopped    stopped    stopped    stopped
ai/credentials.exchangeOAuthCode  refused    stopped    stopped    stopped    stopped
ai/credentials.remove             refused    empty      empty      empty      empty
ai/credentials.saveKey            refused    stopped    stopped    stopped    stopped
ai/credentials.source             refused    stopped    stopped    stopped    stopped
ai/credentials.status             refused    ok         ok         ok         ok
ai/embed.run                      refused    refused    refused    refused    stopped
ai/lab.alternatives               refused    refused    refused    refused    stopped
ai/lab.review                     refused    refused    refused    refused    stopped
ai/lab.rewrite                    refused    refused    refused    refused    stopped
ai/lab.run                        refused    refused    refused    refused    stopped
ai/review.acceptBranch            refused    refused    refused    refused    reads+writes
ai/review.acceptHunks             refused    refused    refused    refused    reads+writes
ai/review.run                     refused    refused    refused    refused    stopped
ai/runs.acknowledge               refused    ok         ok         ok         writes
ai/runs.cancel                    refused    ok         ok         ok         writes
ai/runs.get                       refused    empty      empty      empty      reads
ai/runs.latestRecoverable         refused    refused    refused    refused    empty
ai/runs.usageSummary              refused    ok         ok         ok         ok
ai/transform.run                  refused    refused    refused    refused    stopped
docNodes.append                   refused    refused    refused    refused    writes
docNodes.ensureRoot               refused    refused    refused    refused    ok
docNodes.listRange                refused    refused    refused    refused    reads
docNodes.listSince                refused    refused    refused    refused    reads
docNodes.newestPosition           refused    refused    refused    refused    ok
documents.commitEdit              refused    refused    refused    refused    writes
documents.create                  refused    ok         ok         ok         ok
documents.get                     refused    empty      empty      empty      reads
documents.list                    refused    empty      empty      empty      ok
documents.remove                  refused    refused    refused    refused    writes
documents.rename                  refused    refused    refused    refused    writes
documents.updateCurrentNodeId     refused    refused    refused    refused    writes
documents.updateMarkdown          refused    refused    refused    refused    writes
embeddings.replaceChunks          refused    refused    refused    refused    stopped
embeddings.searchByVector         refused    empty      empty      empty      stopped
export.docx                       refused    refused    refused    refused    writes
files.generateUploadUrl           refused    stopped    stopped    stopped    stopped
files.getImageUrl                 refused    empty      empty      empty      ok
files.registerUpload              refused    empty      empty      empty      ok
overflow.get                      refused    refused    refused    refused    reads
overflow.save                     refused    refused    refused    refused    writes
review.acceptBranch               refused    refused    refused    refused    reads+writes
review.acceptHunks                refused    refused    refused    refused    reads+writes
review.addComment                 refused    refused    writes     writes     writes
review.addShare                   refused    refused    refused    refused    writes
review.aiSuggestBranch            refused    refused    refused    refused    writes
review.blockUser                  refused    ok         ok         ok         ok
review.documentShareState         empty      empty      ok         ok         ok
review.getBranchDiff              refused    refused    refused    refused    reads
review.getReviewerDocument        empty      empty      reads      reads      reads
review.listComments               empty      empty      reads      reads      reads
review.listOpenBranches           refused    refused    refused    refused    ok
review.listSharedWithMe           refused    empty      ok         ok         empty
review.listShares                 refused    refused    refused    refused    ok
review.openBranchCount            refused    refused    refused    refused    ok
review.rejectBranch               refused    refused    refused    refused    writes
review.removeComment              refused    refused    refused    refused    writes
review.reportComment              refused    refused    writes     writes     stopped
review.reviewerAppend             refused    refused    refused    writes     writes
review.revokeShare                refused    refused    refused    refused    writes
review.searchDocuments            refused    ok         ok         ok         ok
review.searchOwnedDocuments       refused    ok         ok         ok         ok
review.setCommentResolved         refused    refused    refused    refused    writes
settings.get                      refused    empty      empty      empty      reads
settings.save                     refused    ok         ok         ok         writes
versions.create                   refused    refused    refused    refused    writes
versions.list                     refused    refused    refused    refused    reads
versions.remove                   refused    refused    refused    refused    writes
versions.rename                   refused    refused    refused    refused    writes
workspaces.get                    refused    empty      empty      empty      empty
workspaces.getForDevice           refused    empty      empty      empty      reads
workspaces.listForUser            refused    empty      empty      empty      ok
workspaces.save                   refused    ok         ok         ok         writes
workspaces.saveForDevice          refused    ok         ok         ok         writes
writingStats.list                 refused    empty      empty      empty      empty
writingStats.record               refused    ok         ok         ok         writes
`;

type World = Awaited<ReturnType<typeof sharedDraft>>;

const replaceWith = (insert: string) =>
	JSON.stringify({ from: 0, to: TEXT.length, insert });

const draft = ({ documentId }: World) => ({ documentId });
const branch = ({ documentId, branchId }: World) => ({ documentId, branchId });
const version = ({ documentId, versionId }: World) => ({
	documentId,
	versionId,
});
const note = ({ commentId }: World) => ({ commentId });
const file = ({ storageId }: World) => ({ storageId });
const run = () => ({ requestId: "req-1" });
const aiRequest = ({ documentId, nodeId }: World) => ({
	requestId: "new-req",
	documentId,
	sourceNodeId: nodeId,
	sourceHash: "a".repeat(64),
	platform: "web",
	traceContent: false,
});
const edit = ({ nodeId }: World, id: string) => ({
	nodeId: id,
	parentNodeId: nodeId,
	patch: replaceWith("changed"),
	selection: null,
	createdAt: 1,
});

type Arguments = Record<string, unknown>;
type Reference<Kind extends "query" | "mutation" | "action"> =
	FunctionReference<Kind, "public", Arguments>;

const ARGUMENTS: Record<string, (world: World) => Arguments> = {
	"ai/consent.accept": () => ({ version: 1 }),
	"ai/credentials.beginOAuth": () => ({
		callbackUrl: "https://other.example/callback",
	}),
	"ai/credentials.exchangeOAuthCode": () => ({ code: "c", state: "s" }),
	"ai/credentials.saveKey": () => ({ apiKey: "k" }),
	"ai/embed.run": (world) => ({ ...aiRequest(world), inputs: ["a"] }),
	"ai/lab.alternatives": (world) => ({
		...aiRequest(world),
		passage: "pay",
		passageFrom: 0,
		scope: "word",
	}),
	"ai/lab.review": (world) => ({ ...aiRequest(world), pass: "clarity" }),
	"ai/lab.rewrite": (world) => ({
		...aiRequest(world),
		passage: "Secret",
		passageFrom: 0,
		problem: "vague",
	}),
	"ai/lab.run": (world) => ({ ...aiRequest(world), target: 10 }),
	"ai/review.acceptBranch": branch,
	"ai/review.acceptHunks": (world) => ({
		...branch(world),
		granularity: "word",
		acceptedHunks: [0],
	}),
	"ai/review.run": (world) => ({ ...aiRequest(world), text: TEXT }),
	"ai/runs.acknowledge": run,
	"ai/runs.cancel": run,
	"ai/runs.get": run,
	"ai/runs.latestRecoverable": (world) => ({
		...draft(world),
		kind: "transform",
	}),
	"ai/runs.usageSummary": () => ({ since: 0 }),
	"ai/transform.run": (world) => ({
		...aiRequest(world),
		instruction: "i",
		selection: "s",
	}),
	"docNodes.append": (world) => ({
		...draft(world),
		...edit(world, "n9"),
		origin: "device",
	}),
	"docNodes.ensureRoot": draft,
	"docNodes.listRange": (world) => ({
		...draft(world),
		after: 0,
		through: null,
	}),
	"docNodes.listSince": draft,
	"docNodes.newestPosition": draft,
	"documents.commitEdit": (world) => ({
		...draft(world),
		node: { ...edit(world, "n8"), origin: "device" },
		markdown: "changed",
		wordCount: 1,
		expectedHeadNodeId: world.nodeId,
		clientMutationId: "edit-1",
	}),
	"documents.get": draft,
	"documents.remove": draft,
	"documents.rename": (world) => ({ ...draft(world), title: "x" }),
	"documents.updateCurrentNodeId": (world) => ({
		...draft(world),
		currentNodeId: world.nodeId,
		markdown: "x",
		wordCount: 1,
		updatedAt: 9e15,
	}),
	"documents.updateMarkdown": (world) => ({
		...draft(world),
		markdown: "x",
		wordCount: 1,
		expectedUpdatedAt: world.updatedAt,
	}),
	"embeddings.replaceChunks": (world) => ({
		...draft(world),
		embeddedNodeId: world.nodeId,
		expectedMarkdown: TEXT,
		chunks: [],
	}),
	"embeddings.searchByVector": () => ({ vector: VECTOR }),
	"export.docx": draft,
	"files.getImageUrl": file,
	"files.registerUpload": file,
	"overflow.get": draft,
	"overflow.save": (world) => ({
		...draft(world),
		markdown: "x",
		expectedRevision: 1,
		clientMutationId: "notes-2",
	}),
	"review.acceptBranch": branch,
	"review.acceptHunks": (world) => ({
		...branch(world),
		granularity: "word",
		acceptedHunks: [0],
	}),
	"review.addComment": (world) => ({
		...draft(world),
		body: "hi",
		anchor: comment("pay"),
	}),
	"review.addShare": (world) => ({
		...draft(world),
		email: "another@example.com",
		role: "suggester",
	}),
	"review.aiSuggestBranch": (world) => ({
		...draft(world),
		branchMarkdown: "x",
	}),
	"review.blockUser": () => ({ userId: "someone" }),
	"review.documentShareState": draft,
	"review.getBranchDiff": branch,
	"review.getReviewerDocument": draft,
	"review.listComments": draft,
	"review.listOpenBranches": draft,
	"review.listShares": draft,
	"review.openBranchCount": draft,
	"review.rejectBranch": branch,
	"review.removeComment": note,
	"review.reportComment": (world) => ({ ...note(world), reason: "spam" }),
	"review.reviewerAppend": (world) => ({
		...draft(world),
		...edit(world, "n7"),
	}),
	"review.revokeShare": ({ shareId }) => ({ shareId }),
	"review.searchDocuments": ({ documentId }) => ({
		documentIds: [documentId],
		text: SECRET,
	}),
	"review.searchOwnedDocuments": () => ({
		text: SECRET,
	}),
	"review.setCommentResolved": (world) => ({ ...note(world), resolved: true }),
	"settings.save": () => ({ json: "{}" }),
	"versions.create": (world) => ({
		...draft(world),
		nodeId: world.nodeId,
		label: "x",
		kind: "manual",
	}),
	"versions.list": draft,
	"versions.remove": version,
	"versions.rename": (world) => ({ ...version(world), label: "x" }),
	"workspaces.getForDevice": () => ({ deviceId: "device" }),
	"workspaces.save": () => ({
		paneTree: "{}",
		openDocumentIds: [],
		activePaneId: "a",
		perPaneViewState: "{}",
	}),
	"workspaces.saveForDevice": () => ({
		deviceId: "device",
		deviceClass: "web",
		json: "{}",
	}),
	"writingStats.record": () => ({ date: "2026-01-01", words: 1 }),
};

const CALLERS = {
	nobody: null,
	stranger: STRANGER,
	commenter: COMMENTER,
	suggester: SUGGESTER,
	owner: OWNER,
};

type PublicFunction = {
	isPublic?: boolean;
	isQuery?: boolean;
	isMutation?: boolean;
};

async function publicFunctions(): Promise<Map<string, PublicFunction>> {
	const found = new Map<string, PublicFunction>();
	for (const [path, load] of Object.entries(convexModules)) {
		if (path.startsWith("./_generated/")) continue;
		for (const [name, value] of Object.entries(await load())) {
			const registered = value as PublicFunction | null;
			if (!registered?.isPublic) continue;
			found.set(`${path.replace(/^\.\/|\.[jt]s$/g, "")}.${name}`, registered);
		}
	}
	return found;
}

async function sharedDraft() {
	const t = limitedBackend();
	const { documentId, nodeId } = await createDraft(t, TEXT);
	const owner = t.withIdentity(OWNER);
	const { shareId } = await owner.mutation(api.review.addShare, {
		documentId,
		email: SUGGESTER.email,
		role: "suggester",
	});
	await owner.mutation(api.review.addShare, {
		documentId,
		email: COMMENTER.email,
		role: "commenter",
	});
	const { branchId } = await t
		.withIdentity(SUGGESTER)
		.mutation(api.review.reviewerAppend, {
			documentId,
			nodeId: "suggestion",
			parentNodeId: nodeId,
			patch: replaceWith(`${TEXT} Thanks.`),
			selection: null,
			createdAt: 1,
		});
	const { commentId } = await owner.mutation(api.review.addComment, {
		documentId,
		body: `${SECRET} comment`,
		anchor: comment("pay"),
	});
	const { versionId } = await owner.mutation(api.versions.create, {
		documentId,
		nodeId,
		label: `${SECRET} v1`,
		kind: "manual",
	});
	await owner.mutation(api.overflow.save, {
		documentId,
		markdown: `${SECRET} notes`,
		expectedRevision: 0,
		clientMutationId: "notes-1",
	});
	const json = JSON.stringify({ x: SECRET });
	await owner.mutation(api.settings.save, { json });
	await owner.mutation(api.workspaces.saveForDevice, {
		deviceId: "device",
		deviceClass: "web",
		json,
	});
	const storageId = await t.run(async (ctx) => {
		await ctx.db.insert("aiRuns", {
			userId: OWNER.subject,
			requestId: "req-1",
			kind: "transform",
			documentId,
			sourceNodeId: nodeId,
			sourceHash: "h",
			sourceMarkdown: TEXT,
			requestHash: "h",
			model: "m",
			status: "outcome_unknown",
			createdAt: 1,
			updatedAt: 1,
		});
		await ctx.db.insert("docChunks", {
			userId: OWNER.subject,
			documentId,
			charStart: 0,
			charEnd: 5,
			text: TEXT,
			embedding: VECTOR,
			embeddedNodeId: nodeId,
			updatedAt: 1,
		});
		const storageId = await ctx.storage.store(new Blob(["image"]));
		await ctx.db.insert("blobs", {
			storageId,
			ownerUserId: OWNER.subject,
			kind: "upload",
			createdAt: 1,
		});
		return storageId;
	});
	const updatedAt = await t.run(
		async (ctx) => (await ctx.db.get(documentId))?.updatedAt ?? 0,
	);
	return {
		t,
		documentId,
		nodeId,
		updatedAt,
		shareId,
		branchId,
		commentId,
		versionId,
		storageId,
	};
}

async function ownerRows(t: Backend): Promise<string> {
	return await t.run(async (ctx) => {
		const owned = await Promise.all([
			ctx.db.query("documents").collect(),
			ctx.db.query("settings").collect(),
			ctx.db.query("aiRuns").collect(),
			ctx.db.query("docChunks").collect(),
			ctx.db.query("workspaces").collect(),
			ctx.db.query("writingStats").collect(),
		]);
		const shares = await ctx.db.query("documentShares").collect();
		const blobs = await ctx.db.query("blobs").collect();
		const drafts = owned[0].filter(
			({ userId, title }) => userId === OWNER.subject && title !== "Untitled",
		);
		const nodes = await ctx.db.query("docNodes").collect();
		return JSON.stringify([
			owned
				.flat()
				.filter(({ userId }) => userId === OWNER.subject)
				.filter((row) => !("title" in row) || row.title !== "Untitled"),
			await ctx.db.query("comments").collect(),
			await ctx.db.query("versions").collect(),
			await ctx.db.query("reviewBranches").collect(),
			await ctx.db.query("commentReports").collect(),
			blobs.filter(({ ownerUserId }) => ownerUserId === OWNER.subject),
			nodes.filter(({ documentId }) =>
				drafts.some(({ _id }) => _id === documentId),
			),
			shares.map(({ granteeUserId: _claimed, ...share }) => share),
		]);
	});
}

const NOT_ALLOWED = /unauthenticated|not[ _]found|only the author/i;

async function outcome(
	name: string,
	registered: PublicFunction,
	caller: keyof typeof CALLERS,
): Promise<string> {
	const world = await sharedDraft();
	const { t } = world;
	const [path = "", exported = ""] = name.split(".");
	const reference = path
		.split("/")
		.concat(exported)
		.reduce<unknown>(
			(node, key) => (node as Record<string, unknown>)[key],
			api,
		);
	const identity = CALLERS[caller];
	const as = identity ? t.withIdentity(identity) : t;
	const args = ARGUMENTS[name]?.(world) ?? {};
	const before = await ownerRows(t);
	const answers: string[] = [];
	try {
		const answer = registered.isQuery
			? await as.query(reference as Reference<"query">, args)
			: registered.isMutation
				? await as.mutation(reference as Reference<"mutation">, args)
				: await as.action(reference as Reference<"action">, args);
		const text = JSON.stringify(answer) ?? "null";
		if (text.includes(SECRET)) answers.push("reads");
		else if (text === "null" || text === "[]") answers.push("empty");
		else answers.push("ok");
	} catch (error) {
		const { data, message } = error as Error & { data?: { code?: string } };
		const reason = data?.code ?? message;
		if (/validator|validation/i.test(reason)) throw error;
		const isPlain = registered.isQuery && !data?.code;
		const refusal = isPlain ? "refused without a code" : "refused";
		answers.push(NOT_ALLOWED.test(reason) ? refusal : "stopped");
	}
	if ((await ownerRows(t)) === before) return answers.join("+");
	return [...answers.filter((answer) => answer === "reads"), "writes"].join(
		"+",
	);
}

const [header = [], ...rows] = EXPECTED.trim()
	.split("\n")
	.map((line) => line.split(/\s+/));

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("who can call what", () => {
	it("has an expected answer for every public function", async () => {
		for (const [, ...expected] of rows) {
			for (const answer of expected) expect(OUTCOMES).toHaveProperty([answer]);
		}
		expect(header.slice(1)).toEqual(Object.keys(CALLERS));
		expect(rows.map(([name]) => name).sort()).toEqual(
			[...(await publicFunctions()).keys()].sort(),
		);
	});

	it.each(
		rows.map(([name = "", ...expected]) => ({ name, expected })),
	)("$name", async ({ name, expected }) => {
		vi.stubGlobal("fetch", async () => {
			throw new Error("no network in this test");
		});
		const registered = (await publicFunctions()).get(name);
		if (!registered) throw new Error(`${name} is not a public function`);
		const answers: string[] = [];
		for (const caller of Object.keys(CALLERS) as (keyof typeof CALLERS)[]) {
			answers.push(await outcome(name, registered, caller));
		}
		expect(answers).toEqual(expected);
	});
});
