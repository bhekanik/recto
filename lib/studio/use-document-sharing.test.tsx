import { ConvexProvider } from "convex/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { fakeServer } from "@/lib/live-query/fake-server";
import { useDocumentSharing } from "./use-document-sharing";

const NAME = "review:documentShareState";
const TIMED_OUT = new Error("Function execution timed out");
const SHARED = { role: "owner", shareCount: 1, shared: true };
const PRIVATE = { role: "owner", shareCount: 0, shared: false };

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let server: ReturnType<typeof fakeServer>;
let sharing: ReturnType<typeof useDocumentSharing>;

function Studio({ id, isListed }: { id: string; isListed: boolean }) {
	sharing = useDocumentSharing({
		documentId: id as Id<"documents">,
		isListedAsOwned: isListed,
		hasShareEnded: false,
	});
	return null;
}
const show = (id: string, isListed = true) =>
	act(async () =>
		root.render(
			<ConvexProvider client={server.client}>
				<Studio id={id} isListed={isListed} />
			</ConvexProvider>,
		),
	);

beforeEach(() => {
	vi.useFakeTimers();
	server = fakeServer({});
	root = createRoot(document.createElement("div"));
});
afterEach(() => {
	act(() => root.unmount());
	vi.useRealTimers();
});

it.each([
	["shared", SHARED],
	["private", PRIVATE],
])("keeps a document %s while the check fails", async (_, answer) => {
	server.answers[NAME] = answer;
	await show("a");
	await act(async () => server.push(NAME, TIMED_OUT));
	expect(sharing).toMatchObject({
		isShared: answer.shared,
		isUnknown: false,
		canComment: true,
		retry: null,
	});
});

it("does not take one document's state for another's", async () => {
	server.answers[NAME] = PRIVATE;
	await show("a");
	server.answers[NAME] = TIMED_OUT;
	await show("b");
	expect(sharing).toMatchObject({ isUnknown: true, isOwned: true });
	expect(sharing.retry).not.toBeNull();
});

it("allows no comments on someone else's document until the check works", async () => {
	server.answers[NAME] = TIMED_OUT;
	await show("a", false);
	expect(sharing).toMatchObject({
		isUnknown: true,
		isOwned: false,
		canComment: false,
	});
	server.answers[NAME] = { role: "commenter", shareCount: 1, shared: true };
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_100);
	});
	expect(sharing).toMatchObject({ isUnknown: false, canComment: true });
});
