import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { holdChecker, requestCheck } from "./client";
import type { CheckOptions, CheckResult } from "./types";

const OPTIONS: CheckOptions = {
	correctness: false,
	style: { passive: true, readability: true, adverb: true, weasel: true },
	variety: "british",
	audience: "general",
	dictionary: [],
	checksOff: [],
};
const TEXT = "The report was written by Jane.";

class SilentWorker extends EventTarget {
	postMessage() {}
	terminate() {}
}

let release: () => void;

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("Worker", SilentWorker);
	release = holdChecker();
});
afterEach(() => {
	release();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("checks the style itself when the worker never starts", async () => {
	const results: CheckResult[] = [];
	requestCheck(TEXT, OPTIONS, (result) => results.push(result));
	await vi.advanceTimersByTimeAsync(9_000);
	expect(results).toEqual([]);

	await vi.advanceTimersByTimeAsync(2_000);
	await vi.waitFor(
		async () => {
			await vi.advanceTimersByTimeAsync(50);
			expect(results[0]?.issues.map((issue) => issue.rule)).toContain(
				"passive-voice",
			);
		},
		{ timeout: 15_000 },
	);
	expect(results[0]?.engine).toBe("unavailable");
}, 20_000);
