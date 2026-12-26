import { ConvexProvider } from "convex/react";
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
import { fakeServer } from "@/lib/live-query/fake-server";
import { useOverflowNotes } from "@/lib/overflow/use-overflow-notes";

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "writer" }) }));
vi.mock("@/lib/studio/settings-context", () => ({
	useStudioSettingsContext: () => ({
		diffGranularity: "word",
		diffLayout: "inline",
	}),
}));
vi.mock("@/lib/workspace/workspace-context", () => ({
	useDocumentHistoryFor: () => ({ nodes: [], materializeAt: () => null }),
	useWorkspace: () => ({ workspace: null, actions: {} }),
}));

const DOC = "doc" as Id<"documents">;
const TIMED_OUT = new Error("Function execution timed out");
const nothing = () => {};

function Overflow() {
	return (
		<OverflowPanel notes={useOverflowNotes(DOC)} onMoveIntoDraft={nothing} />
	);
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
const show = (panel: ReactNode) =>
	act(async () =>
		root.render(
			<ConvexProvider client={server.client}>{panel}</ConvexProvider>,
		),
	);
async function tryAgain() {
	const button = [...document.querySelectorAll("button")].find(
		({ textContent }) => textContent === "Try again",
	);
	await act(async () => button?.click());
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1);
	});
}

beforeEach(() => {
	vi.useFakeTimers();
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

it("keeps Assist off and offers another check when sharing is not known", async () => {
	const check = vi.fn();
	await show(
		<AssistPanel
			availability="unknown"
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
