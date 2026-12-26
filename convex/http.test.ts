// @vitest-environment node
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { MAX_UPLOAD_BYTES } from "./files";
import schema from "./schema";

const modules: Record<string, () => Promise<unknown>> = {
	"./schema.ts": () => import("./schema"),
	"./http.ts": () => import("./http"),
	"./ai/credentials.ts": () => import("./ai/credentials"),
	"./ai/limits.ts": () => import("./ai/limits"),
	"./ai/runs.ts": () => import("./ai/runs"),
	"./files.ts": () => import("./files"),
	"./account.ts": () => import("./account"),
	"./accountGuard.ts": () => import("./accountGuard"),
	"./accountPurge.ts": () => import("./accountPurge"),
	"./blobReferences.ts": () => import("./blobReferences"),
	"./documents.ts": () => import("./documents"),
	"./_generated/api.js": () => import("./_generated/api"),
	"./_generated/server.js": () => import("./_generated/server"),
};

const OWNER = { subject: "owner-user", email: "owner@example.com" };
const originalSiteUrl = process.env.CONVEX_SITE_URL;

beforeEach(() => {
	process.env.CONVEX_SITE_URL = "https://example.convex.site";
});

afterEach(() => {
	if (originalSiteUrl === undefined) delete process.env.CONVEX_SITE_URL;
	else process.env.CONVEX_SITE_URL = originalSiteUrl;
});

function upload(
	t: ReturnType<typeof convexTest>,
	body: BodyInit,
	headers: Record<string, string> = {},
): Promise<Response> {
	return t.fetch("/upload-image", {
		method: "POST",
		headers: { "Content-Type": "image/png", ...headers },
		body,
	});
}

describe("POST /upload-image", () => {
	it("refuses an unauthenticated upload", async () => {
		const t = convexTest(schema, modules);
		const res = await upload(t, new Blob(["bytes"]));
		expect(res.status).toBe(401);
		expect(
			await t.run((ctx) => ctx.db.system.query("_storage").collect()),
		).toHaveLength(0);
	});

	it("stores the bytes and records ownership in one call", async () => {
		const t = convexTest(schema, modules);
		const res = await t.withIdentity(OWNER).fetch("/upload-image", {
			method: "POST",
			headers: { "Content-Type": "image/png" },
			body: new Blob(["bytes"]),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { storageId: string; url: string };
		expect(body.url).toContain("/api/storage/");

		// The point of the endpoint: there is no window in which the file exists
		// and nothing knows whose it is.
		const blobs = await t.run((ctx) => ctx.db.query("blobs").collect());
		expect(blobs).toHaveLength(1);
		expect(blobs[0]).toMatchObject({
			ownerUserId: OWNER.subject,
			kind: "upload",
		});
		expect(blobs[0]?.storageId).toBe(body.storageId);
	});

	it("rejects an empty body", async () => {
		const t = convexTest(schema, modules);
		const res = await t.withIdentity(OWNER).fetch("/upload-image", {
			method: "POST",
			headers: { "Content-Type": "image/png" },
			body: new Blob([]),
		});
		expect(res.status).toBe(400);
	});

	it("rejects an oversized upload without storing it", async () => {
		const t = convexTest(schema, modules);
		// The real body, not a lying Content-Length: the test harness normalises
		// that header away, and the body check is the one that actually protects
		// the deployment anyway.
		const oversized = new Blob([new Uint8Array(MAX_UPLOAD_BYTES + 1)]);
		const res = await t.withIdentity(OWNER).fetch("/upload-image", {
			method: "POST",
			headers: { "Content-Type": "image/png" },
			body: oversized,
		});
		expect(res.status).toBe(413);
		expect(
			await t.run((ctx) => ctx.db.system.query("_storage").collect()),
		).toHaveLength(0);
	});

	it("deletes the file it just stored when the claim is refused", async () => {
		const t = convexTest(schema, modules);
		await t.mutation(internal.account.beginDeletion, { userId: OWNER.subject });

		const res = await t.withIdentity(OWNER).fetch("/upload-image", {
			method: "POST",
			headers: { "Content-Type": "image/png" },
			body: new Blob(["bytes"]),
		});
		expect(res.status).toBe(409);
		// An unclaimed file is the exact failure this endpoint exists to remove,
		// so a refused claim must not leave one behind.
		expect(
			await t.run((ctx) => ctx.db.system.query("_storage").collect()),
		).toHaveLength(0);
		expect(await t.run((ctx) => ctx.db.query("blobs").collect())).toHaveLength(
			0,
		);
	});

	it("answers the browser's preflight", async () => {
		const t = convexTest(schema, modules);
		// The studio is served from a different origin than convex.site, so the
		// browser will not send the POST at all without this.
		const res = await t.fetch("/upload-image", { method: "OPTIONS" });
		expect(res.status).toBe(204);
		expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
		expect(res.headers.get("Access-Control-Allow-Headers")).toContain(
			"Authorization",
		);
		// No Origin reaches the handler here (the harness normalises it away), so
		// this asserts the wildcard fallback rather than the echo.
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
	});
});

describe("POST /upload-image-legacy", () => {
	it("supports a pre-deploy tab without leaving an ownership gap", async () => {
		const t = convexTest(schema, modules);
		const uploadUrl = await t
			.withIdentity(OWNER)
			.mutation(api.files.generateUploadUrl, {});
		const url = new URL(uploadUrl);
		const res = await t.fetch(`${url.pathname}${url.search}`, {
			method: "POST",
			headers: { "Content-Type": "image/png" },
			body: new Blob(["bytes"]),
		});

		expect(res.status).toBe(200);
		const body = (await res.json()) as { storageId: string };
		const blobs = await t.run((ctx) => ctx.db.query("blobs").collect());
		expect(blobs).toHaveLength(1);
		expect(blobs[0]).toMatchObject({
			storageId: body.storageId,
			ownerUserId: OWNER.subject,
		});
		expect(
			await t.run((ctx) => ctx.db.query("legacyUploadGrants").collect()),
		).toHaveLength(0);
	});

	it("deletes bytes from a preloaded upload URL after deletion begins", async () => {
		const t = convexTest(schema, modules);
		const uploadUrl = await t
			.withIdentity(OWNER)
			.mutation(api.files.generateUploadUrl, {});
		await t.mutation(internal.account.beginDeletion, { userId: OWNER.subject });
		const url = new URL(uploadUrl);
		const res = await t.fetch(`${url.pathname}${url.search}`, {
			method: "POST",
			headers: { "Content-Type": "image/png" },
			body: new Blob(["bytes"]),
		});

		expect(res.status).toBe(409);
		expect(
			await t.run((ctx) => ctx.db.system.query("_storage").collect()),
		).toHaveLength(0);
		expect(await t.run((ctx) => ctx.db.query("blobs").collect())).toHaveLength(
			0,
		);
	});
});

describe("a legacy upload URL", () => {
	it("stores one file, and a second upload is refused before it is read", async () => {
		const t = convexTest(schema, modules);
		const { pathname, search } = new URL(
			await t.withIdentity(OWNER).mutation(api.files.generateUploadUrl, {}),
		);
		const send = (body: BodyInit) =>
			t.fetch(`${pathname}${search}`, {
				method: "POST",
				headers: { "Content-Type": "image/png" },
				body,
				duplex: "half",
			} as RequestInit);
		expect((await send(new Blob(["bytes"]))).status).toBe(200);

		const read = vi.fn((controller: ReadableStreamDefaultController) => {
			controller.enqueue(new Uint8Array(1));
			controller.close();
		});
		const second = await send(
			new ReadableStream({ pull: read }, { highWaterMark: 0 }),
		);
		expect(second.status).toBe(401);
		expect(read).not.toHaveBeenCalled();
		expect(
			await t.run((ctx) => ctx.db.system.query("_storage").collect()),
		).toHaveLength(1);
	});

	it("lets one of two simultaneous uploads through", async () => {
		const t = convexTest(schema, modules);
		const url = new URL(
			await t.withIdentity(OWNER).mutation(api.files.generateUploadUrl, {}),
		);
		const token = url.searchParams.get("token") ?? "";
		const spend = () => t.mutation(internal.files.spendLegacyUpload, { token });
		expect(await Promise.all([spend(), spend()])).toEqual([
			OWNER.subject,
			null,
		]);
	});
});

describe("POST /ai/transform before a run is reserved", () => {
	const post = (body: string) => ({
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body,
	});
	const request = {
		requestId: "request",
		documentId: "not-a-document",
		sourceNodeId: "node",
		sourceHash: "hash",
		instruction: "Shorten",
		selection: "text",
		platform: "web",
		traceContent: false,
	};

	it.each([
		[
			"a signed-out writer",
			null,
			JSON.stringify(request),
			401,
			"unauthenticated",
		],
		["broken JSON", OWNER, "{", 400, "invalid_argument"],
		["a missing field", OWNER, "{}", 400, "invalid_argument"],
		[
			"an unknown document",
			OWNER,
			JSON.stringify(request),
			404,
			"document_not_found",
		],
	] as const)("refuses %s with a code", async (_name, identity, body, status, code) => {
		const t = convexTest(schema, modules);
		const caller = identity ? t.withIdentity(identity) : t;
		const response = await caller.fetch("/ai/transform", post(body));

		expect(response.status).toBe(status);
		expect(await response.json()).toMatchObject({ code });
	});
});

describe("POST /ai/transform once the provider is asked", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	async function rewrite(respond: () => Promise<Response>) {
		vi.stubEnv("AI_UNMETERED_USER_IDS", OWNER.subject);
		vi.stubEnv("OPENROUTER_API_KEY", "test-key");
		vi.stubGlobal("fetch", vi.fn(respond));
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		const documentId = await t.run(async (ctx) => {
			await ctx.db.insert("aiConsents", {
				userId: OWNER.subject,
				version: 1,
				acceptedAt: 1,
			});
			const id = await ctx.db.insert("documents", {
				userId: OWNER.subject,
				title: "Draft",
				markdown: "source",
				wordCount: 1,
				currentNodeId: "source",
				createdAt: 1,
				updatedAt: 1,
			});
			await ctx.db.insert("docNodes", {
				documentId: id,
				nodeId: "source",
				parentNodeId: null,
				patch: "",
				snapshot: "source",
				selection: null,
				origin: "edit",
				createdAt: 1,
			});
			return id;
		});
		const digest = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode("source"),
		);
		return await t.withIdentity(OWNER).fetch("/ai/transform", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: crypto.randomUUID(),
				documentId,
				sourceNodeId: "source",
				sourceHash: Buffer.from(digest).toString("hex"),
				instruction: "Shorten",
				selection: "source",
				platform: "web",
				traceContent: false,
			}),
		});
	}

	it.each([
		[400, 400, "ai_request_invalid"],
		[403, 403, "ai_request_refused"],
		[429, 429, "ai_rate_limited"],
	])("names a refusal with status %i", async (refused, status, code) => {
		const response = await rewrite(async () =>
			Response.json({ error: { message: "Refused" } }, { status: refused }),
		);
		expect(response.status).toBe(status);
		expect(await response.json()).toMatchObject({ code });
	});

	it("does not blame the writer's key when Recto's own key is refused", async () => {
		const response = await rewrite(async () =>
			Response.json({ error: { message: "Refused" } }, { status: 401 }),
		);
		expect(await response.json()).toMatchObject({
			code: "ai_provider_unavailable",
		});
	});

	it("never calls a lost connection safe to repeat", async () => {
		const response = await rewrite(async () => {
			throw new TypeError("network");
		});
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			code: "request_outcome_unknown",
		});
	});

	it("streams the text", async () => {
		const response = await rewrite(
			async () =>
				new Response(
					`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Short" } }] })}\n\ndata: [DONE]\n\n`,
					{ headers: { "Content-Type": "text/event-stream" } },
				),
		);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("Short");
	});
});
