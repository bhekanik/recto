import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { asQueryResult } from "@/lib/live-query/fake-server";
import { fakeLocks } from "@/lib/sync/fake-locks";
import { createMemoryStorage } from "@/lib/sync/memory-storage";
import type { OverflowNotes } from "./use-overflow-notes";

const A = "a" as Id<"documents">;
const B = "b" as Id<"documents">;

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
	useConvex: () => null,
	useQuery_experimental: ({
		args,
	}: {
		args: { documentId: string } | "skip";
	}) => asQueryResult(args === "skip" ? undefined : server[args.documentId]),
	useMutation: () => save,
}));

async function load(tabId = "tab") {
	vi.resetModules();
	window.sessionStorage.setItem("recto:tab-id", tabId);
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

let storage: Storage;
let locks: ReturnType<typeof fakeLocks>;

async function refusal(code: string): Promise<Error> {
	const { ConvexError } = await import("convex/values");
	return new ConvexError({ code, message: "Not saved." });
}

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
	storage = createMemoryStorage();
	locks = fakeLocks();
	vi.stubGlobal("localStorage", storage);
	vi.stubGlobal("navigator", { locks });
	window.sessionStorage.clear();
	sent.length = 0;
	throwOnSave = null;
	server.a = { markdown: "A notes", revision: 3 };
	server.b = { markdown: "B notes", revision: 1 };
});

afterEach(() => {
	vi.unstubAllGlobals();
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
		locks.closeTab("tab");

		const second = await load();
		await second.open("a");
		expect(second.notes.text).toBe("A notes plus a paragraph");
		await reply();
		expect(server.a).toMatchObject({
			markdown: "A notes plus a paragraph",
			revision: 4,
		});
		expect(storage.length).toBe(0);
	});

	it("keeps both copies when the server moved on before the reload", async () => {
		const first = await load();
		await first.open("a");
		await first.type("mine");
		server.a = { markdown: "theirs", revision: 4 };
		sent.length = 0;
		locks.closeTab("tab");

		const second = await load();
		await second.open("a");

		expect(second.notes.status).toBe("conflict");
		expect(second.notes.text).toBe("mine");
		expect(second.notes.conflict?.markdown).toBe("theirs");
	});

	it("sends an unanswered save again before newer text", async () => {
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
	});

	it.each([
		["too_large", ["corrected"]],
		["invalid_argument", ["corrected"]],
		["not_found", ["corrected"]],
		["unauthenticated", ["refused"]],
	])("after a %s refusal sends %j", async (code, next) => {
		const view = await load();
		await view.open("a");
		await view.type("refused");
		await wait(600);
		const cause = await refusal(code);
		await act(async () => sent.shift()?.fail(cause));
		expect(view.notes.error).toBe("Not saved.");
		await view.type("corrected");
		await wait(600);
		expect(sent.map((request) => request.args.markdown)).toEqual(next);
	});

	it("never shows Convex's own error text", async () => {
		const view = await load();
		await view.open("a");
		await view.type("kept");
		await wait(600);
		const raw = "[CONVEX M(overflow:save)] [Request ID: 1a2b] Server Error";
		await act(async () => sent.shift()?.fail(new Error(raw)));
		expect(view.notes).toMatchObject({
			status: "error",
			error: "That didn't go through. Try again in a moment.",
			text: "kept",
		});
	});

	it("sends newer text at once when the unanswered save before it is refused", async () => {
		const view = await load();
		await view.open("a");
		await view.type("first");
		await wait(600);
		await act(async () => sent.shift()?.fail(new Error("reply lost")));
		await view.type("second");
		await wait(600);
		const cause = await refusal("too_large");
		await act(async () => sent.shift()?.fail(cause));
		expect(sent.map((request) => request.args.markdown)).toEqual(["second"]);
	});

	it("leaves the unsaved notes of a tab that is still open alone", async () => {
		const first = await load("one");
		await first.open("a");
		await first.type("from one");
		const second = await load("two");
		await second.open("a");
		expect(second.notes.text).toBe("A notes");
		await second.type("from two");
		await act(async () => void second.notes.flush());
		await reply();
		expect(second.notes.status).toBe("saved");
		locks.closeTab("one");
		sent.length = 0;

		const third = await load("three");
		await third.open("a");

		expect(third.notes.text).toBe("from one");
		expect(third.notes.conflict?.markdown).toBe("from two");
	});

	it("leaves notes that their tab wrote again after a reload", async () => {
		const key = "recto:overflow:a:two";
		const reloading = await load("two");
		await reloading.open("a");
		await reloading.type("before the reload");
		locks.closeTab("two");
		const getItem = storage.getItem;
		vi.spyOn(storage, "getItem").mockImplementationOnce((read) => {
			const left = getItem(read);
			storage.setItem(key, (left ?? "").replace("before", "after"));
			return left;
		});
		const first = await load("one");
		await first.open("a");

		expect(first.notes.text).toBe("A notes");
		expect(storage.getItem(key)).toContain("after the reload");
	});

	it("keeps a closed tab's notes with the tab that edits them in place", async () => {
		const key = "recto:overflow:a:closed";
		const closed = await load("closed");
		await closed.open("a");
		await closed.type("from closed");
		locks.closeTab("closed");
		server.a = { markdown: "elsewhere", revision: 4 };
		const setItem = storage.setItem;
		const full = vi
			.spyOn(storage, "setItem")
			.mockImplementation((slot, value) => {
				if (storage.getItem(slot) === null) throw new Error("full");
				setItem(slot, value);
			});
		const second = await load("two");
		await second.open("a");
		await second.type("edited in place");
		full.mockRestore();

		const third = await load("three");
		await third.open("a");
		expect(third.notes.text).toBe("elsewhere");
		expect(storage.getItem(key)).toContain("edited in place");

		await second.type("edited again");
		expect(storage.getItem(key)).toBeNull();
		expect(storage.getItem("recto:overflow:a:two")).toContain("edited again");
	});

	it("recovers the notes and the draft that one closed tab left", async () => {
		const left = { markdown: "from closed", revision: 3, updatedAt: 1 };
		for (const kind of ["draft", "overflow"]) {
			storage.setItem(`recto:${kind}:a:closed`, JSON.stringify(left));
		}
		await load("one");
		const { claimDrafts } = await import("@/lib/sync/draft-buffer");
		const store = await import("./notes-store");
		store.subscribeNotes(A, () => {});
		const drafts = claimDrafts(A);
		store.receiveNotes(A, { markdown: "server", revision: 4 }, save as never);
		await wait(0);
		expect([...((await drafts)?.keys() ?? [])]).toEqual([
			"recto:draft:a:closed",
		]);
		expect(store.notesView(A).text).toBe("from closed");
	});

	it("leaves a closed tab's notes for others when the document closes first", async () => {
		storage.setItem(
			"recto:overflow:b:closed",
			JSON.stringify({ markdown: "from closed", revision: 0 }),
		);
		await load("one");
		const store = await import("./notes-store");
		const close = store.subscribeNotes(B, () => {});
		store.receiveNotes(B, { markdown: "B notes", revision: 1 }, save as never);
		close();
		await wait(0);
		const second = await load("two");
		await second.open("b");
		expect(second.notes).toMatchObject({
			text: "from closed",
			status: "conflict",
		});
	});

	it("lets go of adopted notes that an older version of the app wrote again", async () => {
		const key = "recto:overflow:a";
		storage.setItem(key, JSON.stringify({ markdown: "old", revision: 1 }));
		const setItem = storage.setItem;
		const full = vi.spyOn(storage, "setItem").mockImplementation(() => {
			throw new Error("full");
		});
		const first = await load("one");
		await first.open("a");
		expect(first.notes.text).toBe("old");
		full.mockRestore();
		setItem(key, JSON.stringify({ markdown: "newer", revision: 1 }));
		await first.type("mine");
		const second = await load("two");
		await second.open("a");
		expect(second.notes.text).toBe("newer");
	});

	it("offers the second closed tab's notes to another tab", async () => {
		for (const id of ["x", "y"]) {
			storage.setItem(
				`recto:overflow:a:${id}`,
				JSON.stringify({ markdown: `from ${id}`, revision: 3 }),
			);
		}
		const first = await load("one");
		await first.open("a");
		const second = await load("two");
		await second.open("a");
		expect([first.notes.text, second.notes.text].sort()).toEqual([
			"from x",
			"from y",
		]);
	});

	it("never drops a closed tab's notes while storage refuses every write", async () => {
		const closed = await load("closed");
		await closed.open("a");
		await closed.type("from closed");
		locks.closeTab("closed");
		const refuse = vi.spyOn(storage, "setItem").mockImplementation(() => {
			throw new Error("QuotaExceededError");
		});
		const second = await load("two");
		await second.open("a");
		expect(second.notes.text).toBe("from closed");
		expect(storage.getItem("recto:overflow:a:closed")).toContain("from closed");

		refuse.mockRestore();
		await second.type("from closed, edited");
		expect(storage.getItem("recto:overflow:a:closed")).toBeNull();
		expect(storage.getItem("recto:overflow:a:two")).toContain("edited");
	});

	it("keeps edits to a closed tab's notes when storage has room for one copy", async () => {
		const closed = await load("closed");
		await closed.open("a");
		await closed.type("from closed");
		locks.closeTab("closed");
		server.a = { markdown: "elsewhere", revision: 4 };
		const setItem = storage.setItem;
		vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
			if (storage.length > 0 && storage.getItem(key) === null) {
				throw new Error("QuotaExceededError");
			}
			setItem(key, value);
		});
		const second = await load("two");
		await second.open("a");
		await second.type("from closed, edited");
		locks.closeTab("two", "recto:overflow:a:closed");

		const again = await load("two");
		await again.open("a");

		expect(again.notes.text).toBe("from closed, edited");
	});

	it("offers a closed tab's notes when a draft is opened again", async () => {
		const first = await load("one");
		await first.open("a");
		await first.open("b");
		const second = await load("two");
		await second.open("a");
		await second.type("from two");
		sent.length = 0;
		locks.closeTab("two");

		await first.open("a");
		await reply();

		expect(server.a?.markdown).toBe("from two");
		expect(storage.length).toBe(0);
	});

	it("reads a copy kept before each tab had its own", async () => {
		storage.setItem(
			"recto:overflow:a",
			JSON.stringify({ markdown: "kept earlier", revision: 3 }),
		);
		const view = await load();
		await view.open("a");
		await reply();
		expect(server.a?.markdown).toBe("kept earlier");
		expect(storage.length).toBe(0);
	});

	it("counts a conflict with the writer's own text as saved", async () => {
		const view = await load();
		await view.open("a");
		await view.type("same words");
		await wait(600);
		server.a = { markdown: "same words", revision: 4 };
		await reply();
		expect(view.notes.status).toBe("saved");
		await view.type("same words, more");
		await wait(600);
		await reply();
		expect(server.a).toMatchObject({
			markdown: "same words, more",
			revision: 5,
		});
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
