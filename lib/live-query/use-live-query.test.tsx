import { ConvexProvider } from "convex/react";
import { ConvexError } from "convex/values";
import { act, type ReactNode, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { fakeServer } from "./fake-server";
import { type LiveQuery, useLiveQuery } from "./use-live-query";

const NAME = "review:listShares";
const A = "a" as Id<"documents">;
const B = "b" as Id<"documents">;
const TIMED_OUT = new Error("Function execution timed out");
const REFUSED = new ConvexError({ code: "not_found" });

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let server: ReturnType<typeof fakeServer>;
const seen: Record<string, LiveQuery<unknown>> = {};

function Reader({ id, name }: { id: Id<"documents"> | null; name: string }) {
	seen[name] = useLiveQuery(
		api.review.listShares,
		id ? { documentId: id } : "skip",
	);
	return null;
}
async function wait(ms: number) {
	for (let waited = 0; waited < ms; waited += 10) {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10);
		});
	}
}
async function render(readers: ReactNode) {
	await act(async () =>
		root.render(
			<ConvexProvider client={server.client}>{readers}</ConvexProvider>,
		),
	);
	await wait(10);
}
const show = (id: Id<"documents"> | null) =>
	render(
		id && (
			<>
				<Reader id={id} name="one" />
				<Reader id={id} name="two" />
			</>
		),
	);
const push = (answer: unknown) => act(async () => server.push(NAME, answer));

beforeEach(async () => {
	vi.useFakeTimers();
	server = fakeServer({ [NAME]: ["Ada"] });
	root = createRoot(document.createElement("div"));
	await show(A);
});
afterEach(async () => {
	await act(async () => root.unmount());
	expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
	vi.useRealTimers();
});

it("keeps the last answer through a failure and asks again until it works, for every reader", async () => {
	expect(seen.one).toMatchObject({ data: ["Ada"], error: null });
	await push(TIMED_OUT);
	expect(seen.one).toMatchObject({ data: ["Ada"], error: TIMED_OUT });

	server.answers[NAME] = ["Ada", "Ben"];
	await wait(1_050);
	for (const reader of ["one", "two"]) {
		expect(seen[reader]).toMatchObject({ data: ["Ada", "Ben"], error: null });
	}
});

it.each([
	2_000, 7_000, 10_500,
])("is never stuck in an outage of %i ms, and recovers", async (outage) => {
	server.answers[NAME] = TIMED_OUT;
	await show(B);
	expect(seen.one?.error).toBe(TIMED_OUT);
	for (let waited = 0; waited < outage; waited += 500) {
		await wait(500);
		expect(seen.one).toMatchObject({ data: undefined, isStuck: false });
	}
	server.answers[NAME] = [];
	await wait(4_100);
	expect(seen.two).toMatchObject({ data: [], error: null, isStuck: false });
});

it("is stuck once a retry has failed after ten seconds, stays so while it asks, and can be asked by hand", async () => {
	server.answers[NAME] = TIMED_OUT;
	await show(B);
	await wait(11_100);
	expect(seen.one).toMatchObject({ data: undefined, isStuck: true });

	server.answers[NAME] = [];
	await act(async () => seen.one?.retry());
	expect(seen.one).toMatchObject({ error: TIMED_OUT, isStuck: true });
	await wait(10);
	expect(seen.two).toMatchObject({ data: [], error: null, isStuck: false });
});

it("is not stuck because someone pressed Try again many times", async () => {
	server.answers[NAME] = TIMED_OUT;
	await show(B);
	for (let press = 0; press < 6; press += 1) {
		await act(async () => seen.one?.retry());
		await wait(20);
	}
	expect(seen.one).toMatchObject({ error: TIMED_OUT, isStuck: false });
});

it("asks less often the longer it fails", async () => {
	server.answers[NAME] = TIMED_OUT;
	await show(B);
	const before = server.asked.length;
	await wait(60_000);
	expect(server.asked.length - before).toBe(6);
});

it("starts again at one second after an answer", async () => {
	await push(TIMED_OUT);
	await wait(7_500);
	await push(["Ada"]);
	await push(TIMED_OUT);
	server.answers[NAME] = ["Ben"];
	await wait(1_050);
	expect(seen.one?.data).toEqual(["Ben"]);
});

describe("a refusal", () => {
	it("stops the retry that an earlier failure had planned", async () => {
		await push(TIMED_OUT);
		await wait(200);
		await push(REFUSED);
		const before = server.asked.length;
		await wait(5_000);
		expect(server.asked.length).toBe(before);
		expect(seen.one).toMatchObject({ data: undefined, isStuck: true });
	});

	it("is followed by retries when the query then fails in another way", async () => {
		await push(REFUSED);
		await push(TIMED_OUT);
		server.answers[NAME] = ["Ada"];
		await wait(2_050);
		expect(seen.one?.data).toEqual(["Ada"]);
	});

	it("stays in force through Try again and a timeout, until an answer comes", async () => {
		await push(REFUSED);
		const refused = { data: undefined, error: REFUSED, isStuck: true };
		server.answers[NAME] = TIMED_OUT;
		await act(async () => seen.one?.retry());
		expect(seen.one).toMatchObject(refused);
		await wait(10);
		expect(seen.one).toMatchObject(refused);
		server.answers[NAME] = ["Ada"];
		await wait(2_050);
		expect(seen.one).toMatchObject({
			data: ["Ada"],
			error: null,
			isStuck: false,
		});
	});
});

it("counts from the start for a reader that comes back in the middle of a retry", async () => {
	await render(<Reader id={B} name="one" />);
	await push(TIMED_OUT);
	await act(async () => seen.one?.retry());
	await render(<Reader id={null} name="one" />);
	await render(<Reader id={B} name="one" />);
	const before = server.asked.length;
	await wait(950);
	expect(server.asked.length).toBe(before);
	await wait(100);
	expect(server.asked.length).toBe(before + 1);
	expect(seen.one?.isStuck).toBe(false);
});

it("recovers for a reader that stays when another one leaves during a retry", async () => {
	await push(TIMED_OUT);
	server.answers[NAME] = ["Ben"];
	await act(async () => seen.two?.retry());
	await render(<Reader id={A} name="one" />);
	expect(seen.one).toMatchObject({ data: ["Ben"], error: null });
});

it("recovers in Strict Mode", async () => {
	server.answers[NAME] = TIMED_OUT;
	await render(
		<StrictMode>
			<Reader id={B} name="one" />
		</StrictMode>,
	);
	server.answers[NAME] = ["Ada"];
	await wait(1_050);
	expect(seen.one).toMatchObject({ data: ["Ada"], error: null });
});

it.each([
	["the server refuses", () => push(REFUSED)],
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
