import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { OverflowNotes } from "./use-overflow-notes";

type Save = {
	documentId: string;
	markdown: string;
	expectedRevision: number;
};

const server: Record<string, { markdown: string; revision: number }> = {};
const sent: { args: Save; reply: () => void }[] = [];
const save = (args: Save) =>
	new Promise((resolve) => {
		sent.push({
			args,
			reply: () => {
				const current = server[args.documentId] as (typeof server)[string];
				if (args.expectedRevision !== current.revision) {
					resolve({ saved: false, ...current });
					return;
				}
				const revision = current.revision + 1;
				server[args.documentId] = { markdown: args.markdown, revision };
				resolve({ saved: true, revision });
			},
		});
	});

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
		expect(server.a).toEqual({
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
});
