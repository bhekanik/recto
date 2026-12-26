import { ConvexProvider } from "convex/react";
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { fakeServer } from "./fake-server";
import { type LiveQuery, useLiveQuery } from "./use-live-query";

const NAME = "review:listShares";
const A = "a" as Id<"documents">;
const B = "b" as Id<"documents">;
const TIMED_OUT = new Error("Function execution timed out");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let server: ReturnType<typeof fakeServer>;
const seen: Record<string, LiveQuery<unknown>> = {};

function Reader({ id, name }: { id: Id<"documents">; name: string }) {
	seen[name] = useLiveQuery(api.review.listShares, { documentId: id });
	return null;
}
const show = (id: Id<"documents"> | null) =>
	act(async () =>
		root.render(
			<ConvexProvider client={server.client}>
				{id && <Reader id={id} name="one" />}
				{id && <Reader id={id} name="two" />}
			</ConvexProvider>,
		),
	);
const push = (answer: unknown) => act(async () => server.push(NAME, answer));
const wait = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

beforeEach(async () => {
	vi.useFakeTimers();
	server = fakeServer({ [NAME]: ["Ada"] });
	root = createRoot(document.createElement("div"));
	await show(A);
});
afterEach(() => {
	act(() => root.unmount());
	vi.useRealTimers();
});

it("keeps the last answer through a failure and asks again until it works, for every reader", async () => {
	expect(seen.one).toMatchObject({ data: ["Ada"], error: null });
	await push(TIMED_OUT);
	expect(seen.one).toMatchObject({ data: ["Ada"], error: TIMED_OUT });

	server.answers[NAME] = ["Ada", "Ben"];
	await wait(1_100);
	for (const reader of ["one", "two"]) {
		expect(seen[reader]).toMatchObject({ data: ["Ada", "Ben"], error: null });
	}
});

it("has no answer after a first failure, says when asking again did not help, and can be asked by hand", async () => {
	server.answers[NAME] = TIMED_OUT;
	await show(B);
	expect(seen.one).toMatchObject({ data: undefined, isStuck: false });
	expect(seen.one?.error).toBe(TIMED_OUT);
	await wait(3_100);
	expect(seen.one).toMatchObject({ data: undefined, isStuck: true });

	server.answers[NAME] = [];
	await act(async () => seen.one?.retry());
	await wait(1);
	expect(seen.two).toMatchObject({ data: [], error: null, isStuck: false });
});

it.each([
	["the server refuses", () => push(new ConvexError({ code: "not_found" }))],
	[
		"another document is shown",
		async () => {
			server.answers[NAME] = TIMED_OUT;
			await show(B);
		},
	],
	[
		"the writer signed out and in again",
		async () => {
			server.answers[NAME] = TIMED_OUT;
			await show(null);
			await show(A);
		},
	],
])("lets go of the last answer when %s", async (_, change) => {
	await push(TIMED_OUT);
	expect(seen.one?.data).toEqual(["Ada"]);
	await change();
	expect(seen.one?.data).toBeUndefined();
	expect(seen.one?.error).toBeInstanceOf(Error);
});
