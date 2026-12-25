// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createProvider,
	flushProvider,
	parseProviderUsage,
	providerOutcomeIsUnknown,
	TRACE_LIMIT_MS,
} from "@/convex/ai/provider";

describe("OpenRouter usage", () => {
	it("keeps LangSmith flush failure best-effort", async () => {
		await expect(
			flushProvider({
				flush: async () => {
					throw new Error("trace down");
				},
			}),
		).resolves.toBeUndefined();
	});
	it("converts provider dollars to integer micros", () => {
		expect(
			parseProviderUsage({
				prompt_tokens: 12,
				completion_tokens: 4,
				cost: 0.000123,
				completion_tokens_details: { reasoning_tokens: 2 },
			}),
		).toEqual({
			promptTokens: 12,
			completionTokens: 4,
			reasoningTokens: 2,
			costMicros: 123,
		});
	});
});

describe("whether the provider may have done the work", () => {
	afterEach(() => vi.unstubAllGlobals());

	async function failureFrom(respond: () => Promise<Response>) {
		vi.stubGlobal("fetch", vi.fn(respond));
		const provider = await createProvider({
			apiKey: "test-key",
			userId: "user",
			kind: "transform",
			keySource: "house",
			documentId: "document",
			platform: "test",
			traceContent: false,
			traceAllowed: async () => false,
		});
		try {
			const stream = await provider.client.chat.completions.create({
				model: "model",
				messages: [],
				stream: true,
			});
			for await (const _chunk of stream);
		} catch (error) {
			if (error instanceof Error) return error;
		}
		throw new Error("The request did not fail.");
	}

	const answer = (status: number) => async () =>
		Response.json({ error: { message: "Refused" } }, { status });

	it.each([
		400, 401, 402, 404, 429, 500, 502, 503,
	])("is no after a %i refusal", async (status) => {
		expect(providerOutcomeIsUnknown(await failureFrom(answer(status)))).toBe(
			false,
		);
	});

	it.each([
		["a 408 answer", answer(408)],
		["a 504 answer", answer(504)],
		["a 524 answer", answer(524)],
		[
			"a lost connection",
			async () => {
				throw new TypeError("network");
			},
		],
		[
			"an error after the stream started",
			async () =>
				new Response(
					`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Partial" } }] })}\n\ndata: ${JSON.stringify({ error: { message: "Upstream error", code: 429 } })}\n\n`,
					{ headers: { "Content-Type": "text/event-stream" } },
				),
		],
	] satisfies [
		string,
		() => Promise<Response>,
	][])("is unknown after %s", async (_name, respond) => {
		expect(providerOutcomeIsUnknown(await failureFrom(respond))).toBe(true);
	});
});

describe("a trace that takes too long", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubEnv("LANGSMITH_TRACING", "true");
		vi.stubEnv("LANGSMITH_API_KEY", "test-key");
		vi.spyOn(console, "warn").mockImplementation(() => {});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	async function tracedCall(traceAllowed: () => Promise<boolean>) {
		const trace = { requests: 0, released: false };
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL) => {
				if (String(input).startsWith("https://openrouter.ai/")) {
					return Response.json({
						choices: [{ index: 0, message: { content: "Done" } }],
					});
				}
				trace.requests += 1;
				return new Response("down", { status: 503 });
			}),
		);
		const provider = await createProvider({
			apiKey: "test-key",
			userId: "user",
			kind: "transform",
			keySource: "house",
			documentId: "document",
			platform: "test",
			traceContent: true,
			traceAllowed,
		});
		await provider.client.chat.completions.create({
			model: "model",
			messages: [],
		});
		void flushProvider(provider).then(() => {
			trace.released = true;
		});
		await vi.advanceTimersByTimeAsync(TRACE_LIMIT_MS + 10);
		return trace;
	}

	it("holds the action for ten seconds at most and then sends nothing", async () => {
		const trace = await tracedCall(async () => true);
		expect(trace.released).toBe(true);
		expect(trace.requests).toBeGreaterThan(0);

		const sent = trace.requests;
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(trace.requests).toBe(sent);
	});

	it.each([
		["first", 1],
		["second", 2],
	])("sends nothing when the %s permission check answers late", async (_, slow) => {
		let asked = 0;
		let answer = () => {};
		const trace = await tracedCall(() => {
			asked += 1;
			if (asked < slow) return Promise.resolve(true);
			return new Promise((resolve) => {
				answer = () => resolve(true);
			});
		});
		expect(asked).toBe(slow);
		expect(trace.released).toBe(true);
		answer();
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(trace.requests).toBe(0);
	});
});
