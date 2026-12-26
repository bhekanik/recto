import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { answeringClient, asQueryResult } from "@/lib/live-query/fake-server";

const server = vi.hoisted(() => ({
	rows: [] as { date: string; words: number }[] | Error | undefined,
	sent: [] as { date: string; words: number }[],
}));
const record = async (row: { date: string; words: number }) => {
	server.sent.push(row);
};
vi.mock("convex/react", () => ({
	useConvex: () => answeringClient,
	useMutation: () => record,
	useQuery_experimental: () => asQueryResult(server.rows),
}));

import {
	type UseWritingStatsResult,
	useWritingStats,
} from "./use-writing-stats";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Shown = { doc: string; words: number; ready?: boolean };

async function open(first: Shown) {
	const root = createRoot(document.createElement("div"));
	let result: UseWritingStatsResult | undefined;
	function Harness({ doc, words, ready = true }: Shown) {
		result = useWritingStats({
			activeDocId: doc as Id<"documents">,
			countReady: ready,
			activeWordCount: words,
			goalScope: "daily",
			wordGoalTarget: 0,
			dailyGoalTarget: 500,
			wordGoalKind: "at-least",
		});
		return null;
	}
	const show = (next: Shown) =>
		act(async () => root.render(createElement(Harness, next)));
	await show(first);
	return {
		show,
		stats: () => result as UseWritingStatsResult,
		wait: (ms: number) =>
			act(async () => {
				await vi.advanceTimersByTimeAsync(ms);
			}),
		close: () => act(async () => root.unmount()),
	};
}

describe("writing stats", () => {
	beforeEach(() => {
		server.rows = [];
		server.sent = [];
		vi.useFakeTimers({ now: new Date(2026, 5, 1, 12) });
	});
	afterEach(() => vi.useRealTimers());

	it("records nothing for opening a long document", async () => {
		const studio = await open({ doc: "a", words: 0, ready: false });
		await studio.show({ doc: "a", words: 2000 });
		await studio.wait(31_000);
		await studio.close();
		expect(server.sent).toEqual([]);
	});

	it("reports words added since opening, on top of the day's total", async () => {
		server.rows = [{ date: "2026-06-01", words: 40 }];
		const studio = await open({ doc: "a", words: 2000 });
		await studio.show({ doc: "a", words: 2010 });
		expect(studio.stats().sessionWords).toBe(10);
		expect(studio.stats().todayWords).toBe(50);
		expect(studio.stats().goalLabel).toBe("Daily goal: 50 of 500 words");
		await studio.wait(31_000);
		expect(server.sent).toEqual([{ date: "2026-06-01", words: 50 }]);
		server.rows = [{ date: "2026-06-01", words: 50 }];
		await studio.show({ doc: "a", words: 2015 });
		expect(studio.stats().todayWords).toBe(55);
		await studio.close();
	});

	it("dates words typed before midnight to that day", async () => {
		vi.setSystemTime(new Date(2026, 5, 1, 23, 59, 45));
		const studio = await open({ doc: "a", words: 10 });
		await studio.show({ doc: "a", words: 600 });
		await studio.wait(31_000);
		expect(server.sent).toEqual([{ date: "2026-06-01", words: 590 }]);
		await studio.close();
	});

	it("sends nothing while the earlier words are still loading, then sends them all", async () => {
		server.rows = undefined;
		const studio = await open({ doc: "a", words: 100 });
		await studio.show({ doc: "a", words: 110 });
		await studio.wait(31_000);
		window.dispatchEvent(new Event("beforeunload"));
		expect(server.sent).toEqual([]);

		server.rows = [{ date: "2026-06-01", words: 500 }];
		await studio.show({ doc: "a", words: 130 });
		await studio.wait(31_000);
		expect(server.sent).toEqual([{ date: "2026-06-01", words: 530 }]);
		await studio.close();
	});

	it("does not count or record a day whose earlier words are not known yet", async () => {
		server.rows = new Error("Function execution timed out");
		const studio = await open({ doc: "a", words: 2000 });
		await studio.show({ doc: "a", words: 2010 });
		await studio.wait(31_000);
		window.dispatchEvent(new Event("beforeunload"));
		expect(studio.stats()).toMatchObject({
			todayWords: null,
			streakDays: null,
			goalLabel: "",
		});
		expect(server.sent).toEqual([]);

		server.rows = [{ date: "2026-06-01", words: 40 }];
		await studio.show({ doc: "a", words: 2010 });
		expect(studio.stats().todayWords).toBe(50);
		await studio.wait(31_000);
		expect(server.sent).toEqual([{ date: "2026-06-01", words: 50 }]);
		await studio.close();
	});
});
