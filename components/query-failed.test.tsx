import { ConvexProvider } from "convex/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AssistPanel } from "@/components/ai/assist-panel";
import { DocumentSwitcher } from "@/components/document-switcher";
import { HistoryPanel } from "@/components/history/history-panel";
import { OverflowPanel } from "@/components/overflow/overflow-panel";
import { CommentsPanel } from "@/components/review/comments-panel";
import { ReviewSurface } from "@/components/review/review-surface";
import { ShareDialog } from "@/components/share-dialog";
import type { Id } from "@/convex/_generated/dataModel";
import { fakeServer, ROUND_TRIP_MS } from "@/lib/live-query/fake-server";
import { useOverflowNotes } from "@/lib/overflow/use-overflow-notes";
import { saveDraft } from "@/lib/sync/draft-buffer";
import { createMemoryStorage } from "@/lib/sync/memory-storage";

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "writer" }) }));
vi.mock("@/lib/studio/settings-context", () => ({
	useStudioSettingsContext: () => ({
		diffGranularity: "word",
		diffLayout: "inline",
	}),
}));
vi.mock("@/lib/workspace/workspace-context", () => ({
	useDocumentHistoryFor: () => ({ nodes: [], materializeAt: () => null }),
	useWorkspace: () => ({
		workspace: null,
		actions: {},
		getDocumentSync: nothing,
	}),
}));

const DOC = "doc" as Id<"documents">;
const TIMED_OUT = new Error("Function execution timed out");
const nothing = () => {};
let overflowDoc = DOC;

let overflow: ReturnType<typeof useOverflowNotes>;
function Overflow() {
	overflow = useOverflowNotes(overflowDoc);
	return <OverflowPanel notes={overflow} onMoveIntoDraft={nothing} />;
}

const comments = (
	<CommentsPanel
		documentId={DOC}
		isOwner
		draft={null}
		focusedCommentId={null}
		onClearFocusedComment={nothing}
		onClearDraft={nothing}
		onJumpToComment={nothing}
	/>
);
const versions = (
	<HistoryPanel documentId={DOC} view="versions" onViewChange={nothing} />
);
const suggestions = <ReviewSurface documentId={DOC} open onClose={nothing} />;
const people = (
	<ShareDialog documentId={DOC} title="Essay" open onOpenChange={nothing} />
);
const switcher = (
	<DocumentSwitcher
		open
		onOpenChange={nothing}
		canSplit={false}
		documentActions={{ creating: false } as never}
	/>
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let server: ReturnType<typeof fakeServer>;
const page = () => document.body.textContent ?? "";
async function roundTrip() {
	for (let step = 0; step < 3; step += 1) {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(ROUND_TRIP_MS);
		});
	}
}
async function show(panel: ReactNode) {
	await act(async () =>
		root.render(
			<ConvexProvider client={server.client}>{panel}</ConvexProvider>,
		),
	);
	await roundTrip();
}
async function tryAgain() {
	const button = [...document.querySelectorAll("button")].find(
		({ textContent }) => textContent === "Try again",
	);
	await act(async () => button?.click());
	await roundTrip();
}

beforeEach(() => {
	vi.useFakeTimers();
	overflowDoc = crypto.randomUUID() as Id<"documents">;
	server = fakeServer({
		"documents:list": [],
		"review:listSharedWithMe": [],
	});
	root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.replaceChildren();
	vi.useRealTimers();
});

describe.each([
	[
		"comments",
		comments,
		"review:listComments",
		"The comments did not load.",
		"No comments yet.",
	],
	[
		"versions",
		versions,
		"versions:list",
		"The versions did not load.",
		"No versions yet.",
	],
	[
		"suggestions",
		suggestions,
		"review:listOpenBranches",
		"The suggestions did not load.",
		"No open suggestions.",
	],
	[
		"people with access",
		people,
		"review:listShares",
		"Recto could not check who has access.",
		"Only you can see this document.",
	],
	[
		"own documents",
		switcher,
		"documents:list",
		"Your documents did not load.",
		"No documents yet.",
	],
	[
		"shared documents",
		switcher,
		"review:listSharedWithMe",
		"The documents shared with you did not load.",
		"No documents yet.",
	],
])("%s", (_, panel, query, failed, empty) => {
	it("says that the first load failed, not that there are none, and loads on request", async () => {
		server.answers[query] = TIMED_OUT;
		await show(panel);
		expect(page()).toContain(failed);
		expect(page()).not.toContain(empty);
		server.answers[query] = [];
		await tryAgain();
		expect(page()).toContain(empty);
		expect(page()).not.toContain(failed);
	});

	it("does not call an old empty list empty while the query fails", async () => {
		server.answers[query] = [];
		await show(panel);
		expect(page()).toContain(empty);
		await act(async () => server.push(query, TIMED_OUT));
		expect(page()).toContain(failed);
		expect(page()).not.toContain(empty);
	});
});

it("keeps the people with access on screen and says the list may be old", async () => {
	server.answers["review:listShares"] = [
		{ _id: "share", granteeEmail: "ada@example.com", role: "commenter" },
	];
	await show(people);
	await act(async () => server.push("review:listShares", TIMED_OUT));
	expect(page()).toContain("ada@example.com");
	expect(page()).toContain("This list may be out of date.");
});

it("clears the comments of a document that is no longer shared", async () => {
	server.answers["review:listComments"] = [];
	await show(comments);
	await act(async () => server.push("review:listComments", TIMED_OUT));
	await act(async () => server.push("review:listComments", null));
	expect(page()).toContain("You can no longer see the comments");
});

it("offers to load the Overflow notes again", async () => {
	server.answers["overflow:get"] = TIMED_OUT;
	await show(<Overflow />);
	expect(page()).toContain("These notes did not load.");
	server.answers["overflow:get"] = { markdown: "Spare words", revision: 1 };
	await tryAgain();
	expect(document.querySelector("textarea")?.value).toBe("Spare words");
	expect(page()).not.toContain("did not load");
});

describe.each([
	"not_found",
	"unauthenticated",
])("Overflow notes after the refusal %s", (code) => {
	const notes = { markdown: "Private note", revision: 3 };
	const area = () => document.querySelector("textarea");
	const saved: unknown[] = [];
	const wait = (ms: number) =>
		act(async () => {
			await vi.advanceTimersByTimeAsync(ms);
		});
	const expectNoNotes = () => {
		expect(area()?.value).toBe("");
		expect(area()?.disabled).toBe(true);
		expect(overflow.currentText()).toBe("");
		expect(page()).toContain("These notes did not load.");
	};
	beforeEach(async () => {
		saved.length = 0;
		server.mutations["overflow:save"] = async ({ markdown }) => {
			saved.push(markdown);
			return { saved: true, revision: 4 };
		};
		server.answers["overflow:get"] = notes;
		await show(<Overflow />);
		expect(area()?.value).toBe("Private note");
		await act(async () => overflow.setText("Private note and more"));
		const refused = new ConvexError({ code });
		await act(async () => server.push("overflow:get", refused));
	});

	it("are off the screen and not saved, also when Try again times out", async () => {
		expectNoNotes();
		await wait(600);
		server.answers["overflow:get"] = TIMED_OUT;
		await tryAgain();
		expectNoNotes();
		expect(await overflow.replaceAndSave("Other")).toBe(false);
		await act(async () => overflow.setText("Other"));
		await wait(600);
		expectNoNotes();

		await show(null);
		await show(<Overflow />);
		expectNoNotes();
		await show(null);
		expect(saved).toEqual([]);
	});

	it("come back with the words not sent yet, which are then saved", async () => {
		server.answers["overflow:get"] = TIMED_OUT;
		await tryAgain();
		server.answers["overflow:get"] = notes;
		await tryAgain();
		expect(area()?.value).toBe("Private note and more");
		expect(area()?.disabled).toBe(false);
		expect(page()).not.toContain("did not load");
		expect(saved).toEqual(["Private note and more"]);
	});
});

it("searches unsaved text locally and only asks for the other bodies", async () => {
	server.answers["documents:list"] = [
		{ _id: DOC, title: "Essay", wordCount: 3 },
		{ _id: "other", title: "Other essay", wordCount: 3 },
	];
	const query = vi.fn().mockImplementation(async (ref, args) => {
		const name = getFunctionName(ref);
		if (name === "review:searchOwnedDocuments") {
			if (args.text === "old text") {
				return { ids: [DOC], complete: true };
			}
			return { ids: [], complete: true };
		}
		return { ids: [], checked: args.documentIds.length };
	});
	Object.assign(server.client, { query });
	vi.stubGlobal("localStorage", createMemoryStorage());
	try {
		expect(saveDraft(DOC, "Café")).toBe(true);
		await show(switcher);
		const input = document.querySelector<HTMLInputElement>("[cmdk-input]");
		if (!input) throw new Error("Missing search input");
		const type = async (value: string) => {
			await act(async () => {
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(input, value);
				input.dispatchEvent(new Event("input", { bubbles: true }));
			});
			await act(async () => {
				await vi.advanceTimersByTimeAsync(300);
			});
		};
		await type("essay cafe");
		expect(page()).toContain("Essay");
		expect(page()).not.toContain("Other essay");
		expect(query).toHaveBeenCalledTimes(1);
		expect(getFunctionName(query.mock.calls[0]?.[0])).toBe(
			"review:searchOwnedDocuments",
		);
		expect(query.mock.calls[0]?.[1]).toEqual({ text: "essay cafe" });
		await type("old text");
		expect(page()).not.toContain("Essay");
		expect(query).toHaveBeenCalledTimes(2);
		expect(getFunctionName(query.mock.calls[1]?.[0])).toBe(
			"review:searchOwnedDocuments",
		);
		expect(query.mock.calls[1]?.[1]).toEqual({ text: "old text" });
	} finally {
		vi.unstubAllGlobals();
	}
});

it("falls back to batched searchDocuments when searchOwnedDocuments is incomplete and surfaces failures", async () => {
	server.answers["documents:list"] = [
		{ _id: "first", title: "First", wordCount: 3 },
		{ _id: "second", title: "Second", wordCount: 3 },
	];
	let shouldFail = false;
	const query = vi.fn().mockImplementation(async (ref, args) => {
		const name = getFunctionName(ref);
		if (name === "review:searchOwnedDocuments") {
			return { ids: ["first"], complete: false };
		}
		if (name === "review:searchDocuments") {
			if (shouldFail) throw TIMED_OUT;
			return { ids: ["second"], checked: args.documentIds.length };
		}
		return null;
	});
	Object.assign(server.client, { query });
	await show(switcher);
	const input = document.querySelector<HTMLInputElement>("[cmdk-input]");
	if (!input) throw new Error("Missing search input");
	const type = async (value: string) => {
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, value);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			await vi.advanceTimersByTimeAsync(300);
		});
	};
	await type("needle");
	expect(page()).toContain("First");
	expect(page()).toContain("Second");
	expect(page()).not.toContain("Some documents could not be searched.");
	expect(query).toHaveBeenCalledTimes(2);
	expect(getFunctionName(query.mock.calls[0]?.[0])).toBe(
		"review:searchOwnedDocuments",
	);
	expect(getFunctionName(query.mock.calls[1]?.[0])).toBe(
		"review:searchDocuments",
	);
	expect(query.mock.calls[1]?.[1]).toEqual({
		text: "needle",
		documentIds: ["second"],
	});

	shouldFail = true;
	await type("needle two");
	expect(page()).toContain("First");
	expect(page()).toContain("Some documents could not be searched.");
});

it("stops showing shared documents after a refusal, and does not ask again", async () => {
	server.answers["review:listSharedWithMe"] = [
		{ _id: "shared", title: "Shared Secret", role: "suggester", updatedAt: 2 },
	];
	await show(switcher);
	expect(page()).toContain("Shared Secret");
	const refused = new ConvexError({ code: "unauthenticated" });
	await act(async () => server.push("review:listSharedWithMe", refused));
	expect(page()).not.toContain("Shared Secret");
	const before = server.asked.length;
	await act(async () => {
		await vi.advanceTimersByTimeAsync(5_000);
	});
	expect(server.asked.length).toBe(before);
});

it("keeps Assist off and offers another check when sharing is not known", async () => {
	const check = vi.fn();
	await show(
		<AssistPanel
			availability="unknown"
			savedKeyLast4={undefined}
			onManageKey={vi.fn()}
			onCheckAgain={check}
			busy={false}
			reviewFirst={false}
			result={null}
			onBack={nothing}
			onReviewFirstChange={nothing}
			onRun={nothing}
		/>,
	);
	expect(page()).toContain("Recto could not check if Assist can be used here.");
	expect(page()).not.toContain("Turn on Assist");
	await tryAgain();
	expect(check).toHaveBeenCalledOnce();
});
