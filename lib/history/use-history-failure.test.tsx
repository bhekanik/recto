import { ConvexProvider } from "convex/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { fakeServer } from "@/lib/live-query/fake-server";
import { useHistoryFailure, useHistoryNodes } from "./use-history-nodes";

const ESSAY = "essay" as Id<"documents">;
const TIMED_OUT = new Error("Function execution timed out");
const RANGE = "docNodes:listRange";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let server: ReturnType<typeof fakeServer>;
let pages: Record<string, unknown>;
let failure: ReturnType<typeof useHistoryFailure>;
let nodes: ReturnType<typeof useHistoryNodes>;

function Host({ isEnabled }: { isEnabled: boolean }) {
	failure = useHistoryFailure(ESSAY);
	nodes = useHistoryNodes(isEnabled ? ESSAY : null, "root");
	return null;
}
const show = (isEnabled: boolean) =>
	act(async () =>
		root.render(
			<ConvexProvider client={server.client}>
				<Host isEnabled={isEnabled} />
			</ConvexProvider>,
		),
	);
async function wait(ms: number) {
	for (let waited = 0; waited < ms; waited += 25) {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(25);
		});
	}
}

beforeEach(async () => {
	vi.useFakeTimers();
	pages = { "0:open": TIMED_OUT, "200:open": { nodes: [], next: null } };
	server = fakeServer({
		"docNodes:newestPosition": 200,
		[RANGE]: ({ after, through }: Record<string, unknown>) =>
			pages[`${after}:${through ?? "open"}`],
	});
	root = createRoot(document.createElement("div"));
	await show(true);
});
afterEach(async () => {
	await act(async () => root.unmount());
	vi.useRealTimers();
});

it("is over when the failed part loads, before the parts after it do", async () => {
	await wait(11_200);
	expect(failure).toMatchObject({ error: TIMED_OUT, isStuck: true });
	pages["0:open"] = { nodes: [{ nodeId: "root" }], next: 100 };
	await act(async () => failure.retry());
	await wait(100);
	expect(nodes).toBeUndefined();
	expect(failure).toMatchObject({ error: null, isStuck: false });

	const before = server.asked.length;
	await act(async () => failure.retry());
	await wait(20_000);
	expect(server.asked.length).toBe(before);
});

it.each([
	["waits to ask again", 100],
	["asks again", 1_025],
])("leaves nothing behind when the history is turned off while it %s", async (_, ms) => {
	await wait(ms);
	expect(failure.error).toBe(TIMED_OUT);
	await show(false);
	expect(failure.error).toBeNull();
	await wait(25);
	const before = server.asked.length;
	await wait(20_000);
	expect(server.asked.length).toBe(before);
	const answer = vi.fn();
	await act(async () => server.push(RANGE, answer));
	expect(answer).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});
