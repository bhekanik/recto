import {
	ConvexProvider,
	type ConvexReactClient,
	useAction,
	useMutation,
} from "convex/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { createConvexClient } from "./convex-client";

type Sent = { type: string; requestId?: number };

let socket: FakeSocket;
class FakeSocket {
	readyState = 0;
	sent: Sent[] = [];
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
	refuse() {
		const requests = this.sent.filter(
			({ type }) => type === "Mutation" || type === "Action",
		);
		return act(async () => {
			for (const { type, requestId } of requests) {
				this.onmessage?.({
					data: JSON.stringify({
						type: `${type}Response`,
						requestId,
						success: false,
						result: "Refused",
						logLines: [],
					}),
				});
			}
		});
	}
}

function useWrites() {
	return {
		text: useMutation(api.documents.updateMarkdown),
		notes: useMutation(api.overflow.save),
		rename: useMutation(api.documents.rename),
		layout: useMutation(api.workspaces.saveForDevice),
		settings: useMutation(api.settings.save),
		key: useAction(api.ai.credentials.saveKey),
	};
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let client: ConvexReactClient;
let writes: ReturnType<typeof useWrites>;
let added: [string, EventListenerOrEventListenerObject][];

function Writer() {
	writes = useWrites();
	return null;
}

const documentId = "essay" as Id<"documents">;
const layout = () =>
	writes.layout({ deviceId: "d", deviceClass: "web", json: "{}" });
const settings = () => writes.settings({ json: "{}" });
const text = () =>
	writes.text({
		documentId,
		markdown: "typed",
		wordCount: 1,
		expectedUpdatedAt: 1,
	});

function closingWarns(): boolean {
	const closing = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(closing);
	return closing.defaultPrevented;
}

beforeEach(async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const listen = vi.spyOn(window, "addEventListener");
	client = createConvexClient("https://example.convex.cloud", {
		webSocketConstructor: FakeSocket as never,
	});
	added = listen.mock.calls.map(([type, listener]) => [type, listener]);
	listen.mockRestore();
	root = createRoot(document.createElement("div"));
	await act(async () =>
		root.render(
			<ConvexProvider client={client}>
				<Writer />
			</ConvexProvider>,
		),
	);
});

afterEach(async () => {
	await act(async () => root.unmount());
	await client.close();
	for (const [type, listener] of added)
		window.removeEventListener(type, listener);
	vi.restoreAllMocks();
});

it("closes without a prompt while only a layout or settings save is on its way", async () => {
	await act(async () => {
		void layout();
		void settings();
	});
	expect(socket.sent.filter(({ type }) => type === "Mutation")).toHaveLength(2);
	expect(closingWarns()).toBe(false);
});

it.each([
	["document text", () => text()],
	[
		"Overflow notes",
		() =>
			writes.notes({
				documentId,
				markdown: "note",
				expectedRevision: 0,
				clientMutationId: "c",
			}),
	],
	["a new title", () => writes.rename({ documentId, title: "New" })],
	["an Assist key", () => writes.key({ apiKey: "k" })],
])("warns until the server answers for %s", async (_, write) => {
	let request: Promise<unknown> | undefined;
	await act(async () => {
		layout().catch(() => {});
		request = write();
		request.catch(() => {});
	});
	expect(closingWarns()).toBe(true);
	await socket.refuse();
	await expect(request).rejects.toThrow("Refused");
	expect(closingWarns()).toBe(false);
});

it("warns for document text that the connection is not there to take", async () => {
	await act(async () => socket.close());
	await act(async () => {
		void text();
	});
	expect(closingWarns()).toBe(true);
});
