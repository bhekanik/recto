import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";

const navigateTo = vi.fn();
const convex = vi.hoisted(() => ({
	branches: [] as { headNodeId: string }[],
}));

vi.mock("convex/react", async () => {
	const { getFunctionName } = await import("convex/server");
	return {
		useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) =>
			args === "skip"
				? undefined
				: getFunctionName(ref) === "review:listOpenBranches"
					? convex.branches
					: [],
		useMutation: () => vi.fn(),
	};
});
vi.mock("@/lib/studio/settings-context", () => ({
	useStudioSettingsContext: () => ({
		diffGranularity: "word",
		diffLayout: "inline",
	}),
}));
vi.mock("@/components/review/review-surface", () => ({
	ReviewSurface: ({ open }: { open: boolean }) =>
		open ? <div role="dialog">Review</div> : null,
}));

const node = (nodeId: string, parentNodeId: string | null, origin: string) => ({
	nodeId,
	parentNodeId,
	origin,
	patch: JSON.stringify({ from: 0, to: 0, insert: nodeId }),
	selection: null,
	createdAt: 1,
});
const history = {
	nodes: [
		node("root", null, "server"),
		node("mine", "root", "device"),
		node("first", "mine", "review:ada"),
		node("second", "first", "review:ada"),
	],
	currentNodeId: "mine",
	navigateTo,
	materializeAt: (nodeId: string) => `Text of ${nodeId}`,
};
vi.mock("@/lib/workspace/workspace-context", () => ({
	useDocumentHistoryFor: () => history,
}));

const { HistoryPanel } = await import("./history-panel");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot>;

afterEach(async () => {
	await act(async () => root.unmount());
	document.body.replaceChildren();
	navigateTo.mockReset();
});

function button(name: string) {
	const found = [...document.querySelectorAll("button")].find((candidate) =>
		candidate.textContent?.includes(name),
	);
	if (!found) throw new Error(`no button: ${name}`);
	return found;
}
const press = (name: string) => act(async () => button(name).click());

async function show(branches: { headNodeId: string }[]) {
	convex.branches = branches;
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () =>
		root.render(
			<HistoryPanel
				documentId={"doc" as Id<"documents">}
				view="tree"
				onViewChange={vi.fn()}
			/>,
		),
	);
}

it("shows a suggestion and offers its review, and leaves the draft where it is", async () => {
	await show([{ headNodeId: "second" }]);
	expect(button("first").textContent).toContain("Suggestion");
	expect(button("mine").textContent).not.toContain("Suggestion");

	await press("first");
	expect(navigateTo).not.toHaveBeenCalled();
	expect(document.body.textContent).toContain("Text of first");

	await press("Review suggestions");
	expect(document.querySelector("[role=dialog]")).not.toBeNull();

	await press("mine");
	expect(navigateTo).toHaveBeenCalledWith("mine");
	expect(document.body.textContent).not.toContain("Text of first");
});

it("says so when a suggestion no longer waits for a review", async () => {
	await show([]);
	await press("second");
	expect(document.body.textContent).toContain(
		"This suggestion was already accepted or rejected.",
	);
	expect(() => button("Review suggestions")).toThrow();
});
