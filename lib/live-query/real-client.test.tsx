import { ConvexProvider, ConvexReactClient } from "convex/react";
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { type LiveQuery, useLiveQuery } from "./use-live-query";

type Modification = { type: string; queryId: number };
type Sent = { type: string; modifications?: Modification[] };

let socket: FakeSocket;
class FakeSocket {
	readyState = 0;
	sent: Sent[] = [];
	version = { querySet: 0, ts: "AAAAAAAAAAA=", identity: 0 };
	onopen: (() => void) | null = null;
	onmessage: ((message: { data: string }) => void) | null = null;
	onclose: ((event: { code: number; reason: string }) => void) | null = null;
	constructor() {
		socket = this;
		queueMicrotask(() => {
			this.readyState = 1;
			this.onopen?.();
		});
	}
	send(message: string) {
		this.sent.push(JSON.parse(message));
	}
	close() {
		this.readyState = 3;
		this.onclose?.({ code: 1000, reason: "" });
	}
	requests(type: "Add" | "Remove") {
		return this.sent
			.flatMap(({ modifications = [] }) => modifications)
			.filter((modification) => modification.type === type)
			.map(({ queryId }) => queryId);
	}
	answer(...modifications: object[]) {
		const startVersion = this.version;
		const ts = startVersion.querySet + 1;
		this.version = {
			querySet: ts,
			ts: `${"ABCDEFGH"[ts]}QAAAAAAAAA=`,
			identity: 0,
		};
		const endVersion = this.version;
		const data = {
			type: "Transition",
			startVersion,
			endVersion,
			modifications,
		};
		return act(async () => this.onmessage?.({ data: JSON.stringify(data) }));
	}
}

const failed = (queryId: number | undefined, errorData?: object) => ({
	type: "QueryFailed",
	queryId,
	errorMessage: "Function execution timed out",
	errorData,
	logLines: [],
	journal: null,
});
const removed = (queryId: number | undefined) => ({
	type: "QueryRemoved",
	queryId,
});
const worked = (queryId: number | undefined, value: unknown) => ({
	type: "QueryUpdated",
	queryId,
	value,
	logLines: [],
	journal: null,
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let client: ConvexReactClient;
let seen: LiveQuery<unknown>;
let history: LiveQuery<unknown>[];

function Reader() {
	seen = useLiveQuery(api.review.listShares, {
		documentId: "essay" as Id<"documents">,
	});
	history.push(seen);
	return null;
}
const wait = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => {});
	history = [];
	client = new ConvexReactClient("https://example.convex.cloud", {
		webSocketConstructor: FakeSocket as never,
		unsavedChangesWarning: false,
	});
	root = createRoot(document.createElement("div"));
	await act(async () =>
		root.render(
			<ConvexProvider client={client}>
				<Reader />
			</ConvexProvider>,
		),
	);
	await wait(0);
});
afterEach(async () => {
	await act(async () => root.unmount());
	await client.close();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

it("waits for the answer to its own retry, however slow, and takes it", async () => {
	const [first] = socket.requests("Add");
	await socket.answer(failed(first));
	expect(seen).toMatchObject({ data: undefined, isStuck: false });
	await wait(1_005);
	const [, second] = socket.requests("Add");
	expect(second).toBeDefined();
	await socket.answer(removed(first));

	await wait(20_000);
	expect(socket.requests("Remove")).toEqual([first]);
	expect(socket.requests("Add")).toHaveLength(2);
	expect(seen.isStuck).toBe(false);

	await socket.answer(worked(second, ["Ada"]));
	expect(seen).toMatchObject({ data: ["Ada"], error: null });
	await wait(5_000);
	expect(socket.requests("Add")).toHaveLength(2);
	expect(socket.requests("Remove")).toEqual([first]);
});

it("counts a retry as failed when the removal and the new failure arrive together", async () => {
	const [first] = socket.requests("Add");
	await socket.answer(failed(first));
	await wait(1_005);
	const [, second] = socket.requests("Add");
	await socket.answer(removed(first), failed(second));
	await wait(1_900);
	expect(socket.requests("Add")).toHaveLength(2);
	await wait(200);
	expect(socket.requests("Add")).toHaveLength(3);
});

it("keeps a refusal in force until the server answers", async () => {
	const [first] = socket.requests("Add");
	await socket.answer(worked(first, ["Ada"]));
	await socket.answer(failed(first, { code: "not_found" }));

	history = [];
	await act(async () => seen.retry());
	await wait(1);
	const [, second] = socket.requests("Add");
	await socket.answer(removed(first));
	await socket.answer(failed(second));
	expect(history.length).toBeGreaterThan(0);
	for (const shown of history) {
		expect(shown).toMatchObject({ data: undefined, isStuck: true });
		expect(shown.error).toBeInstanceOf(ConvexError);
	}

	await wait(2_005);
	const [, , third] = socket.requests("Add");
	await socket.answer(removed(second), worked(third, []));
	expect(seen).toMatchObject({ data: [], error: null });
});
