import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { asQueryResult } from "@/lib/live-query/fake-server";

const navigateTo = vi.fn();
const convex = vi.hoisted(() => ({
	branches: [] as { headNodeId: string }[],
}));

vi.mock("convex/react", async () => {
	const { getFunctionName } = await import("convex/server");
	return {
		useConvex: () => null,
		useQuery_experimental: ({
			query,
			args,
		}: {
			query: Parameters<typeof getFunctionName>[0];
			args: unknown;
		}) =>
			asQueryResult(
				args === "skip"
					? undefined
					: getFunctionName(query) === "review:listOpenBranches"
						? convex.branches
						: [],
			),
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
const reviewed = {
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
let history = reviewed;
vi.mock("@/lib/workspace/workspace-context", () => ({
	useDocumentHistoryFor: () => history,
}));

type HistoryView = "tree" | "versions";
const { HistoryPanel } = await import("./history-panel");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot>;

afterEach(async () => {
	await act(async () => root.unmount());
	document.body.replaceChildren();
	navigateTo.mockReset();
	history = reviewed;
	vi.restoreAllMocks();
});

function button(name: string) {
	const found = [...document.querySelectorAll("button")].find((candidate) =>
		candidate.textContent?.includes(name),
	);
	if (!found) throw new Error(`no button: ${name}`);
	return found;
}
const press = (name: string) => act(async () => button(name).click());

async function show(branches: { headNodeId: string }[], view?: HistoryView) {
	convex.branches = branches;
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await render(view);
}

async function render(view: HistoryView = "tree") {
	await act(async () =>
		root.render(
			<HistoryPanel
				documentId={"doc" as Id<"documents">}
				view={view}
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

it("offers no review of a closed suggestion that another reviewer wrote on", async () => {
	history = {
		...reviewed,
		nodes: [...reviewed.nodes, node("third", "second", "review:bob")],
	};
	await show([{ headNodeId: "third" }]);
	await press("second");
	expect(document.querySelector("[role=status]")?.textContent).toBe(
		"This suggestion was already accepted or rejected.",
	);
});

it("closes the suggestion when the list of versions opens", async () => {
	await show([{ headNodeId: "second" }]);
	await press("first");
	await render("versions");
	expect(document.body.textContent).not.toContain("Text of first");
});

it("lists an edit whose parent is gone, and shows and compares its text", async () => {
	history = {
		...reviewed,
		nodes: [...reviewed.nodes, node("refused", "deleted", "device")],
	};
	await show([]);
	const row = button("refused").closest("li");
	expect(row?.textContent).not.toContain("Document created");

	await act(async () => button("refused").focus());
	expect(document.body.textContent).toContain("Text of refused");

	for (const name of ["refused", "mine"]) {
		const compare = button(name)
			.closest("li")
			?.querySelector<HTMLButtonElement>("[data-compare]");
		await act(async () => compare?.click());
	}
	expect(
		document.querySelector("[aria-label=Comparison]")?.textContent,
	).toContain("refused");

	await press("refused");
	expect(navigateTo).toHaveBeenCalledWith("refused");
});

const line = (length: number) =>
	Array.from({ length }, (_, i) =>
		node(`edit ${i}.`, i === 0 ? null : `edit ${i - 1}.`, "device"),
	);
const pressKey = (key: string) =>
	act(async () =>
		document.activeElement?.dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true }),
		),
	);

it("draws only the rows near the view of a long history, with their place in it", async () => {
	history = { ...reviewed, nodes: line(20_000), currentNodeId: "edit 9000." };
	await show([]);
	const rows = document.querySelectorAll("li");
	expect(rows.length).toBeGreaterThan(20);
	expect(rows.length).toBeLessThan(200);
	const current = document.querySelector("[aria-current]")?.closest("li");
	expect(current?.textContent).toContain("edit 9000.");
	expect(current?.getAttribute("aria-posinset")).toBe("9001");
	expect(current?.getAttribute("aria-setsize")).toBe("20000");

	vi.spyOn(
		HTMLUListElement.prototype,
		"getBoundingClientRect",
	).mockImplementation(function (this: HTMLUListElement) {
		const scrolled = this.parentElement?.scrollTop ?? 0;
		return new DOMRect(0, -scrolled, 300, 20_000 * 30);
	});
	await act(async () => {
		const box = document.querySelector("ul")?.parentElement;
		if (!box) throw new Error("no scroll box");
		box.scrollTop = 15_000 * 30;
		box.dispatchEvent(new Event("scroll"));
	});
	expect(button("edit 15000.")).toBeDefined();
	expect(document.querySelectorAll("li").length).toBeLessThan(200);
});

it("moves by key to rows that were not drawn, and keeps the focus when edits arrive", async () => {
	history = { ...reviewed, nodes: line(5_000), currentNodeId: "edit 2500." };
	await show([]);
	await act(async () => button("edit 2500.").focus());

	await pressKey("End");
	expect(document.activeElement).toBe(button("edit 4999."));
	await pressKey("ArrowUp");
	const focused = button("edit 4998.");
	expect(document.activeElement).toBe(focused);

	history = { ...history, nodes: line(5_003), currentNodeId: "edit 5002." };
	await render();
	expect(focused.isConnected).toBe(true);
	expect(document.activeElement).toBe(focused);
	expect(button("edit 4999.")).toBeDefined();

	await pressKey("Home");
	expect(document.activeElement).toBe(button("Document created"));
});
