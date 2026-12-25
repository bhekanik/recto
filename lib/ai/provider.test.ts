// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createProvider,
	flushProvider,
	parseProviderUsage,
	providerOutcomeIsUnknown,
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
		400, 401, 402, 404, 429,
	])("is no after a %i refusal", async (status) => {
		expect(providerOutcomeIsUnknown(await failureFrom(answer(status)))).toBe(
			false,
		);
	});

	it.each([
		["a 408 answer", answer(408)],
		["a 500 answer", answer(500)],
		["a 502 answer", answer(502)],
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
