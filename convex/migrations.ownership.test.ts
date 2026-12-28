import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules: Record<string, () => Promise<unknown>> = {
	"./documentCleanup.ts": () => import("./documentCleanup"),
	"./documents.ts": () => import("./documents"),
	"./docNodes.ts": () => import("./docNodes"),
	"./migrations.ts": () => import("./migrations"),
	"./overflow.ts": () => import("./overflow"),
	"./review.ts": () => import("./review"),
	"./settings.ts": () => import("./settings"),
	"./workspaces.ts": () => import("./workspaces"),
	"./writingStats.ts": () => import("./writingStats"),
	"./_generated/api.js": () => import("./_generated/api"),
	"./_generated/server.js": () => import("./_generated/server"),
};

const OLD_OWNER = { subject: "user_old", email: "old@example.com" };
const NEW_OWNER = { subject: "user_new", email: "new@example.com" };
const OTHER = { subject: "user_other", email: "other@example.com" };

it("migrates every user-owned table across bounded passes and preserves reads", async () => {
	const t = convexTest(schema, modules);
	const oldClient = t.withIdentity(OLD_OWNER);
	const { documentId, rootNodeId } = await oldClient.mutation(
		api.documents.create,
		{ title: "Café Draft" },
	);
	await oldClient.mutation(api.settings.save, {
		json: JSON.stringify({ theme: "paper" }),
	});
	await oldClient.mutation(api.workspaces.saveForDevice, {
		deviceId: "mac-1",
		deviceClass: "mac",
		json: JSON.stringify({ open: [documentId] }),
	});
	await oldClient.mutation(api.writingStats.record, {
		date: "2026-12-27",
		words: 420,
	});

	const otherDoc = await t
		.withIdentity(OTHER)
		.mutation(api.documents.create, { title: "Shared" });

	await t.run(async (ctx) => {
		const storageId = await ctx.storage.store(new Blob(["image"]));
		const runId = await ctx.db.insert("aiRuns", {
			userId: OLD_OWNER.subject,
			requestId: "req-1",
			kind: "review",
			documentId,
			sourceNodeId: rootNodeId,
			sourceHash: "hash",
			requestHash: "req-hash",
			model: "openai/gpt-5",
			status: "succeeded",
			createdAt: 10,
			updatedAt: 20,
		});
		await ctx.db.insert("aiActiveRuns", {
			userId: OLD_OWNER.subject,
			documentId,
			kind: "review",
			runId,
			sourceNodeId: rootNodeId,
			updatedAt: 20,
		});
		await ctx.db.insert("aiUsage", {
			userId: OLD_OWNER.subject,
			runId,
			kind: "review",
			model: "openai/gpt-5",
			promptTokens: 10,
			completionTokens: 5,
			reasoningTokens: 0,
			costMicros: 100,
			keySource: "house",
			latencyMs: 50,
			documentId,
			createdAt: 20,
		});
		await ctx.db.insert("aiConsents", {
			userId: OLD_OWNER.subject,
			version: 2,
			acceptedAt: 100,
		});
		await ctx.db.insert("aiCredentials", {
			userId: OLD_OWNER.subject,
			provider: "openrouter",
			ciphertext: new Uint8Array([1, 2]).buffer,
			iv: new Uint8Array([3, 4]).buffer,
			keyVersion: 1,
			last4: "9999",
			createdAt: 10,
			updatedAt: 20,
		});
		await ctx.db.insert("aiCredentialIntents", {
			userId: OLD_OWNER.subject,
			generation: 3,
			updatedAt: 30,
		});
		await ctx.db.insert("aiOAuthSessions", {
			userId: OLD_OWNER.subject,
			generation: 3,
			stateHash: "state-1",
			verifierCiphertext: new Uint8Array([5]).buffer,
			verifierIv: new Uint8Array([6]).buffer,
			keyVersion: 1,
			createdAt: 10,
			expiresAt: 1000,
		});
		await ctx.db.insert("aiDocumentDeletions", {
			documentId,
			userId: OLD_OWNER.subject,
			createdAt: 10,
			updatedAt: 20,
		});
		const commentId = await ctx.db.insert("comments", {
			documentId: otherDoc.documentId,
			authorUserId: OLD_OWNER.subject,
			authorName: "BK",
			anchor: { quote: "a", prefix: "", suffix: "", offsetHint: 0 },
			body: "Note",
			resolved: false,
			createdAt: 15,
		});
		await ctx.db.insert("commentReports", {
			commentId,
			documentId: otherDoc.documentId,
			reporterUserId: OLD_OWNER.subject,
			reportedUserId: OTHER.subject,
			reason: "spam",
			status: "open",
			createdAt: 16,
		});
		await ctx.db.insert("userBlocks", {
			blockerUserId: OLD_OWNER.subject,
			blockedUserId: OTHER.subject,
			createdAt: 17,
		});
		await ctx.db.insert("docNodes", {
			documentId: otherDoc.documentId,
			nodeId: "sug-1",
			parentNodeId: otherDoc.rootNodeId,
			patch: "{}",
			selection: null,
			origin: `review:${OLD_OWNER.subject}`,
			authorUserId: OLD_OWNER.subject,
			createdAt: 18,
		});
		await ctx.db.insert("documentShares", {
			documentId,
			ownerUserId: OLD_OWNER.subject,
			granteeEmail: OTHER.email,
			granteeUserId: OTHER.subject,
			role: "commenter",
			createdAt: 19,
		});
		await ctx.db.insert("documentShares", {
			documentId: otherDoc.documentId,
			ownerUserId: OTHER.subject,
			granteeEmail: OLD_OWNER.email,
			granteeUserId: OLD_OWNER.subject,
			role: "suggester",
			createdAt: 20,
		});
		await ctx.db.insert("reviewBranches", {
			documentId: otherDoc.documentId,
			reviewerUserId: OLD_OWNER.subject,
			baseNodeId: otherDoc.rootNodeId,
			headNodeId: "sug-1",
			status: "open",
			createdAt: 21,
			updatedAt: 21,
		});
		await ctx.db.insert("docChunks", {
			userId: OLD_OWNER.subject,
			documentId,
			charStart: 0,
			charEnd: 5,
			text: "hello",
			embedding: Array(1536).fill(0),
			embeddedNodeId: rootNodeId,
			updatedAt: 22,
		});
		await ctx.db.insert("blobs", {
			storageId,
			ownerUserId: OLD_OWNER.subject,
			kind: "upload",
			createdAt: 23,
		});
		await ctx.db.insert("legacyUploadGrants", {
			token: "tok-1",
			userId: OLD_OWNER.subject,
			expiresAt: 1000,
		});
		await ctx.db.insert("blobRefSources", {
			ownerUserId: OLD_OWNER.subject,
			source: "document",
			sourceId: documentId,
			tokens: ["tok-1"],
		});
		await ctx.db.insert("blobRefs", {
			token: "tok-1",
			ownerUserId: OLD_OWNER.subject,
			count: 1,
		});
	});

	let done = false;
	for (let pass = 0; pass < 20 && !done; pass += 1) {
		const step = await t.mutation(internal.migrations.migrateUserOwnership, {
			fromUserId: OLD_OWNER.subject,
			toUserId: NEW_OWNER.subject,
			limit: 3,
		});
		done = step.done;
	}
	expect(done).toBe(true);

	const newClient = t.withIdentity(NEW_OWNER);
	const docs = await newClient.query(api.documents.list, {});
	expect(docs.map((doc) => doc._id)).toEqual([documentId]);
	expect(await oldClient.query(api.documents.list, {})).toEqual([]);
	expect(await newClient.query(api.settings.get, {})).toMatchObject({
		json: JSON.stringify({ theme: "paper" }),
	});
	expect(
		await newClient.query(api.workspaces.getForDevice, { deviceId: "mac-1" }),
	).toMatchObject({ json: JSON.stringify({ open: [documentId] }) });

	const state = await t.run(async (ctx) => ({
		node: await ctx.db
			.query("docNodes")
			.withIndex("by_document_node", (q) =>
				q.eq("documentId", otherDoc.documentId).eq("nodeId", "sug-1"),
			)
			.unique(),
		oldBlobRef: await ctx.db
			.query("blobRefs")
			.withIndex("by_token_owner", (q) =>
				q.eq("token", "tok-1").eq("ownerUserId", OLD_OWNER.subject),
			)
			.unique(),
		newBlobRef: await ctx.db
			.query("blobRefs")
			.withIndex("by_token_owner", (q) =>
				q.eq("token", "tok-1").eq("ownerUserId", NEW_OWNER.subject),
			)
			.unique(),
		stats: await ctx.db
			.query("writingStats")
			.withIndex("by_user", (q) => q.eq("userId", NEW_OWNER.subject))
			.collect(),
		sharesAsOwner: await ctx.db
			.query("documentShares")
			.withIndex("by_owner_grantee_user", (q) =>
				q.eq("ownerUserId", NEW_OWNER.subject),
			)
			.collect(),
		sharesAsGrantee: await ctx.db
			.query("documentShares")
			.withIndex("by_grantee_user", (q) =>
				q.eq("granteeUserId", NEW_OWNER.subject),
			)
			.collect(),
		oldAccented: await ctx.db
			.query("documentAccentedIndex")
			.withIndex("by_user", (q) => q.eq("userId", OLD_OWNER.subject))
			.collect(),
		newAccented: await ctx.db
			.query("documentAccentedIndex")
			.withIndex("by_user", (q) => q.eq("userId", NEW_OWNER.subject))
			.collect(),
	}));
	expect(state.node?.authorUserId).toBe(NEW_OWNER.subject);
	expect(state.node?.origin).toBe(`review:${NEW_OWNER.subject}`);
	expect(state.oldBlobRef).toBeNull();
	expect(state.newBlobRef?.count).toBe(1);
	expect(state.stats.map((row) => row.words)).toEqual([420]);
	expect(state.sharesAsOwner).toHaveLength(1);
	expect(state.sharesAsGrantee).toHaveLength(1);
	expect(state.oldAccented).toHaveLength(0);
	expect(state.newAccented.map((row) => row.documentId)).toEqual([documentId]);

	const second = await t.mutation(internal.migrations.migrateUserOwnership, {
		fromUserId: OLD_OWNER.subject,
		toUserId: NEW_OWNER.subject,
	});
	expect(second).toEqual({ migrated: 0, deletedDuplicates: 0, done: true });
});

it("merges duplicate singletons and writing stats without losing newer data", async () => {
	const t = convexTest(schema, modules);
	await t.run(async (ctx) => {
		await ctx.db.insert("settings", {
			userId: OLD_OWNER.subject,
			json: '{"theme":"paper"}',
			updatedAt: 200,
		});
		await ctx.db.insert("settings", {
			userId: NEW_OWNER.subject,
			json: '{"theme":"twilight"}',
			updatedAt: 100,
		});
		await ctx.db.insert("writingStats", {
			userId: OLD_OWNER.subject,
			date: "2026-12-27",
			words: 500,
			updatedAt: 150,
		});
		await ctx.db.insert("writingStats", {
			userId: NEW_OWNER.subject,
			date: "2026-12-27",
			words: 300,
			updatedAt: 250,
		});
	});

	let done = false;
	for (let pass = 0; pass < 5 && !done; pass += 1) {
		const step = await t.mutation(internal.migrations.migrateUserOwnership, {
			fromUserId: OLD_OWNER.subject,
			toUserId: NEW_OWNER.subject,
		});
		done = step.done;
	}
	expect(done).toBe(true);

	const merged = await t.run(async (ctx) => ({
		settings: await ctx.db
			.query("settings")
			.withIndex("by_user", (q) => q.eq("userId", NEW_OWNER.subject))
			.collect(),
		stats: await ctx.db
			.query("writingStats")
			.withIndex("by_user", (q) => q.eq("userId", NEW_OWNER.subject))
			.collect(),
	}));
	expect(merged.settings).toHaveLength(1);
	expect(merged.settings[0]?.json).toBe('{"theme":"paper"}');
	expect(merged.stats).toHaveLength(1);
	expect(merged.stats[0]?.words).toBe(500);
	expect(merged.stats[0]?.updatedAt).toBe(250);
});

it("refuses to migrate when either user has an active deletion tombstone", async () => {
	const t = convexTest(schema, modules);
	await t.run(async (ctx) => {
		await ctx.db.insert("accountDeletions", {
			userId: OLD_OWNER.subject,
			startedAt: 1,
			updatedAt: 1,
			phase: "rows",
		});
	});
	await expect(
		t.mutation(internal.migrations.migrateUserOwnership, {
			fromUserId: OLD_OWNER.subject,
			toUserId: NEW_OWNER.subject,
		}),
	).rejects.toThrow("account deletion is active");
});

it("removes unresolved email-only self-shares when toEmail is provided while keeping third-party shares", async () => {
	const t = convexTest(schema, modules);
	const oldClient = t.withIdentity(OLD_OWNER);
	const { documentId: selfOnlyDoc } = await oldClient.mutation(
		api.documents.create,
		{ title: "Self invite" },
	);
	const { documentId: mixedDoc } = await oldClient.mutation(
		api.documents.create,
		{ title: "Mixed invites" },
	);
	await oldClient.mutation(api.review.addShare, {
		documentId: selfOnlyDoc,
		email: NEW_OWNER.email,
		role: "commenter",
	});
	await oldClient.mutation(api.review.addShare, {
		documentId: mixedDoc,
		email: OTHER.email,
		role: "suggester",
	});
	await t.run(async (ctx) => {
		await ctx.db.insert("documentShares", {
			documentId: mixedDoc,
			ownerUserId: OLD_OWNER.subject,
			granteeEmail: NEW_OWNER.email,
			granteeUserId: OTHER.subject,
			role: "commenter",
			createdAt: 10,
		});
		await ctx.db.insert("documentShares", {
			documentId: selfOnlyDoc,
			ownerUserId: NEW_OWNER.subject,
			granteeEmail: NEW_OWNER.email,
			role: "commenter",
			createdAt: 11,
		});
	});

	let done = false;
	for (let pass = 0; pass < 10 && !done; pass += 1) {
		const step = await t.mutation(internal.migrations.migrateUserOwnership, {
			fromUserId: OLD_OWNER.subject,
			toUserId: NEW_OWNER.subject,
			toEmail: "  NEW@Example.COM ",
		});
		done = step.done;
	}
	expect(done).toBe(true);

	const newClient = t.withIdentity(NEW_OWNER);
	expect(
		await newClient.query(api.review.documentShareState, {
			documentId: selfOnlyDoc,
		}),
	).toEqual({ role: "owner", shareCount: 0, shared: false });
	const remainingShares = await t.run((ctx) =>
		ctx.db.query("documentShares").collect(),
	);
	expect(
		remainingShares.map((row) => ({
			documentId: row.documentId,
			ownerUserId: row.ownerUserId,
			granteeEmail: row.granteeEmail,
			granteeUserId: row.granteeUserId,
		})),
	).toEqual([
		{
			documentId: mixedDoc,
			ownerUserId: NEW_OWNER.subject,
			granteeEmail: OTHER.email,
			granteeUserId: undefined,
		},
		{
			documentId: mixedDoc,
			ownerUserId: NEW_OWNER.subject,
			granteeEmail: NEW_OWNER.email,
			granteeUserId: OTHER.subject,
		},
	]);
});
