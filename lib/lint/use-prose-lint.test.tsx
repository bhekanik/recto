import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { analyze } from "./analyze";
import { analyzeInParts } from "./in-parts";
import type { LintWorkerMessage, LintWorkerRequest } from "./types";
import { useProseLint } from "./use-prose-lint";

const ALL = { passive: true, readability: true, adverb: true, weasel: true };
const TEXT = "---\ntitle: T\n---\n\nThe report was written by Jane.\n";

class SilentWorker extends EventTarget {
	postMessage() {}
	terminate() {}
}

beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("marks the text itself when the worker never starts", async () => {
	vi.stubGlobal("Worker", SilentWorker);
	let marked: string[] = [];
	function Pane() {
		const { docIssues } = useProseLint(() => TEXT, ALL, true, 0);
		marked = docIssues.map(({ from, to }) => TEXT.slice(from, to));
		return null;
	}
	const root = createRoot(document.createElement("div"));
	await act(async () => root.render(<Pane />));
	await act(() => vi.advanceTimersByTimeAsync(9_000));
	expect(marked).toEqual([]);

	await act(() => vi.advanceTimersByTimeAsync(2_000));
	await vi.waitFor(async () => {
		await act(() => vi.advanceTimersByTimeAsync(50));
		expect(marked).toContain("written");
	});
	act(() => root.unmount());
});

it("says so when the worker could not check the text", async () => {
	class FailingWorker extends EventTarget {
		postMessage({ id }: LintWorkerRequest) {
			const data: LintWorkerMessage = { type: "failed", id };
			this.dispatchEvent(new MessageEvent("message", { data }));
		}
		terminate() {}
	}
	vi.stubGlobal("Worker", FailingWorker);
	let count: number | null = 0;
	function Pane() {
		count = useProseLint(() => TEXT, ALL, true, 0).count;
		return null;
	}
	const root = createRoot(document.createElement("div"));
	await act(async () => root.render(<Pane />));
	await act(() => vi.advanceTimersByTimeAsync(1_000));
	expect(count).toBeNull();
	act(() => root.unmount());
});

it("finds the same issues in parts as in one go, fenced code left alone", async () => {
	vi.useRealTimers();
	const paragraph =
		"The report was written by Jane. She very quickly ran home.\n\n";
	const text = `${paragraph.repeat(60)}\`\`\`\nIt was very quickly done.\n\n${"It was very quickly done.\n\n".repeat(200)}\`\`\`\n\n${paragraph.repeat(60)}`;
	let parts = 0;
	const inParts = await analyzeInParts(
		text,
		(part) => {
			parts += 1;
			return analyze(part, ALL);
		},
		async () => true,
	);
	expect(parts).toBeGreaterThan(1);
	expect(inParts).toEqual(await analyze(text, ALL));
});
