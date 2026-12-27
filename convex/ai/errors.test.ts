import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import {
	aiError,
	errorCode,
	errorMessage,
	httpStatusForAiError,
	isTextTooLong,
} from "./errors";

function errorWith(data: unknown): Error {
	return Object.assign(new Error("plain"), { data });
}

function thrownBy(run: () => never): Error {
	try {
		return run();
	} catch (error) {
		if (error instanceof Error) return error;
		throw error;
	}
}

describe("AI error data", () => {
	it("reads the code and the message of an error that aiError throws", () => {
		const error = thrownBy(() => aiError("ai_text_too_long", "Too long."));

		expect(errorCode(error)).toBe("ai_text_too_long");
		expect(errorMessage(error)).toBe("Too long.");
		expect(isTextTooLong(error)).toBe(true);
		expect(httpStatusForAiError(error)).toBe(413);
	});

	it.each([
		["has no message", { code: "ai_rate_limited" }],
		[
			"has an undefined message",
			{ code: "ai_rate_limited", message: undefined },
		],
		["has extra fields", { code: "ai_rate_limited", retryAfter: 3 }],
	])("keeps the code when the data %s", (_, data) => {
		const error = errorWith(data);

		expect(errorCode(error)).toBe("ai_rate_limited");
		expect(errorMessage(error)).toBe("plain");
		expect(httpStatusForAiError(error)).toBe(429);
	});

	it("keeps an empty message", () => {
		expect(errorMessage(errorWith({ code: "x", message: "" }))).toBe("");
	});

	it("uses the values that it checked when they change on each read", () => {
		const changing = (first: string, later: number) => {
			let reads = 0;
			return () => (reads++ === 0 ? first : later);
		};
		const errorThatChanges = () => {
			const data = Object.defineProperties(
				{},
				{
					code: { get: changing("ai_rate_limited", 123) },
					message: { get: changing("Wait.", 777) },
				},
			);
			return errorWith(data);
		};

		expect(errorCode(errorThatChanges())).toBe("ai_rate_limited");
		expect(errorMessage(errorThatChanges())).toBe("Wait.");
	});

	it.each([
		["is missing", undefined],
		["is null", null],
		["is a string", '{"code":"ai_rate_limited"}'],
		["is a list", Object.assign([], { code: "ai_rate_limited" })],
		["has no code", { message: "Hidden." }],
		["has a code that is not text", { code: 429, message: "Hidden." }],
		["has a null message", { code: "ai_rate_limited", message: null }],
		["has a message that is not text", { code: "ai_rate_limited", message: 1 }],
	])("falls back when the data %s", (_, data) => {
		const error = errorWith(data);

		expect(errorCode(error)).toBe("ai_provider_failed");
		expect(errorMessage(error)).toBe("plain");
		expect(isTextTooLong(error)).toBe(false);
		expect(httpStatusForAiError(error)).toBe(503);
	});

	it("falls back for an error that carries no data", () => {
		expect(errorCode(new Error("plain"))).toBe("ai_provider_failed");
		expect(errorMessage(new ConvexError("text"))).toBe("text");
	});
});
