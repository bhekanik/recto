import { ConvexError } from "convex/values";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { OverflowNotes } from "./use-overflow-notes";

type Save = {
	documentId: string;
	markdown: string;
	expectedRevision: number;
	clientMutationId: string;
};

const server: Record<
	string,
	{ markdown: string; revision: number; saveId?: string }
> = {};
const sent: {
	args: Save;
	reply: () => void;
	fail: (cause: Error) => void;
}[] = [];
let throwOnSave: Error | null = null;
const save = (args: Save) => {
	if (throwOnSave) throw throwOnSave;
	return new Promise((resolve, reject) => {
		sent.push({
			args,
			fail: reject,
			reply: () => {
				const current = server[args.documentId] as (typeof server)[string];
				if (current.saveId === args.clientMutationId) {
					resolve({ saved: true, revision: current.revision });
					return;
				}
				if (args.expectedRevision !== current.revision) {
					resolve({ saved: false, ...current });
					return;
				}
				const revision = current.revision + 1;
				server[args.documentId] = {
					markdown: args.markdown,
					revision,
					saveId: args.clientMutationId,
				};
				resolve({ saved: true, revision });
			},
		});
	});
};

vi.mock("convex/react", () => ({
	useQuery: (_: unknown, args: { documentId: string } | "skip") =>
		args === "skip" ? undefined : server[args.documentId],
	useMutation: () => save,
}));

async function load() {
	vi.resetModules();
	const { useOverflowNotes } = await import("./use-overflow-notes");
	let api: OverflowNotes | undefined;
	const root = createRoot(document.createElement("div"));
	const Probe = ({ id }: { id: string }) => {
		api = useOverflowNotes(id as Id<"documents">);
		return null;
	};
	return {
		open: (id: string) =>
			act(async () => root.render(createElement(Probe, { id }))),
		close: () => act(async () => root.unmount()),
		type: (text: string) => act(async () => api?.setText(text)),
		get notes() {
			return api as OverflowNotes;
		},
	};
}

const stored = new Map<string, string>();
/** happy-dom in this project's vitest config exposes no `window.localStorage`. */
const storage = {
	getItem: (key: string) => stored.get(key) ?? null,
	setItem: (key: string, value: string) => void stored.set(key, value),
	removeItem: (key: string) => void stored.delete(key),
};

const wait = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

const reply = async () => {
	for (const request of sent.splice(0)) {
		await act(async () => request.reply());
	}
};

beforeEach(() => {
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
	vi.useFakeTimers();
	stored.clear();
	Object.defineProperty(window, "localStorage", {
		value: storage,
		configurable: true,
	});
	sent.length = 0;
	throwOnSave = null;
	server.a = { markdown: "A notes", revision: 3 };
	server.b = { markdown: "B notes", revision: 1 };
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("Overflow notes per document", () => {
	it("saves each document's own text across switches, even with storage broken", async () => {
		vi.spyOn(storage, "setItem").mockImplementation(() => {
			throw new Error("QuotaExceededError");
		});
		const view = await load();
		await view.open("a");
		await view.type("A v1");
		await wait(600);
		await view.type("A v2");
		await wait(600);
		await view.open("b");
		await view.type("B private");
		await reply();
		await reply();
		await view.close();
		await reply();

		expect(server.a?.markdown).toBe("A v2");
		expect(server.b?.markdown).toBe("B private");
	});

	it("recovers an unacknowledged edit after a reload", async () => {
		const first = await load();
		await first.open("a");
		await first.type("A notes plus a paragraph");

		const second = await load();
		await second.open("a");
		expect(second.notes.text).toBe("A notes plus a paragraph");
		await reply();
		expect(server.a).toMatchObject({
			markdown: "A notes plus a paragraph",
			revision: 4,
		});
		expect(stored.size).toBe(0);
	});

	it("keeps both copies when the server moved on before the reload", async () => {
		const first = await load();
		await first.open("a");
		await first.type("mine");
		server.a = { markdown: "theirs", revision: 4 };
		sent.length = 0;

		const second = await load();
		await second.open("a");

		expect(second.notes.status).toBe("conflict");
		expect(second.notes.text).toBe("mine");
		expect(second.notes.conflict?.markdown).toBe("theirs");
	});

	it("sends an unanswered save again before newer text, but not a refused one", async () => {
		const view = await load();
		await view.open("a");
		await view.type("first");
		await wait(600);
		await reply();
		await view.type("second");
		await wait(600);
		const unanswered = sent.shift();
		server.a = {
			markdown: "second",
			revision: 5,
			saveId: unanswered?.args.clientMutationId,
		};
		await act(async () => unanswered?.fail(new Error("reply lost")));
		await view.type("third");
		await wait(600);
		await reply();
		await reply();
		expect(view.notes.status).toBe("saved");
		expect(server.a).toMatchObject({ markdown: "third", revision: 6 });

		await view.type("too long");
		await wait(600);
		const refused = sent.shift();
		await act(async () =>
			refused?.fail(new ConvexError({ code: "too_large", message: "Full" })),
		);
		await view.type("short");
		await wait(600);
		expect(sent.map((request) => request.args.markdown)).toEqual(["short"]);
	});

	it("saves again after a save that threw at once", async () => {
		const view = await load();
		await view.open("a");
		throwOnSave = new Error("closed");
		await view.type("kept");
		await wait(600);
		expect(view.notes.status).toBe("error");

		throwOnSave = null;
		let retries = 0;
		void view.notes.flush().then(() => {
			retries += 1;
		});
		await wait(0);
		await reply();

		expect(retries).toBe(1);
		expect(server.a?.markdown).toBe("kept");
	});

	it("takes the newest remote copy when the writer gives up their own", async () => {
		const view = await load();
		await view.open("a");
		await view.type("mine");
		await wait(600);
		server.a = { markdown: "theirs", revision: 4 };
		await reply();
		expect(view.notes.status).toBe("conflict");
		server.a = { markdown: "theirs, later", revision: 5 };
		await view.open("a");

		await act(async () => view.notes.resolve(false));

		expect(view.notes.text).toBe("theirs, later");
		expect(view.notes.status).toBe("saved");
	});
});
