import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { AI_REVIEWER_AUTHOR_ID } from "@/lib/ai/review";
import { asQueryResult } from "@/lib/live-query/fake-server";
import { ReviewSurface } from "./review-surface";

const convex = vi.hoisted(() => ({
	branches: [] as unknown[],
	diff: {} as Record<string, unknown>,
	mutate: vi.fn(),
	action: vi.fn(),
}));

vi.mock("convex/react", async () => {
	const { getFunctionName } = await import("convex/server");
	return {
		useConvex: () => null,
		useQuery_experimental: ({
			query,
		}: {
			query: Parameters<typeof getFunctionName>[0];
		}) =>
			asQueryResult(
				getFunctionName(query) === "review:getBranchDiff"
					? convex.diff
					: convex.branches,
			),
		useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
			const name = getFunctionName(ref);
			return (args: unknown) => convex.mutate(name, args);
		},
		useAction: (ref: Parameters<typeof getFunctionName>[0]) => {
			const name = getFunctionName(ref);
			return (args: unknown) => convex.action(name, args);
		},
	};
});
vi.mock("@/lib/studio/settings-context", () => ({
	useStudioSettingsContext: () => ({
		diffGranularity: "word",
		diffLayout: "inline",
		toggleDiffGranularity: vi.fn(),
		toggleDiffLayout: vi.fn(),
	}),
}));

const reviewed = { branchHeadNodeId: "r1", headNodeId: "o2", updatedAt: 7 };

describe("the review surface", () => {
	let root: ReturnType<typeof createRoot> | null = null;
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

	afterEach(async () => {
		await act(async () => root?.unmount());
		root = null;
		document.body.replaceChildren();
		convex.mutate.mockReset();
		convex.action.mockReset();
	});

	async function show(
		conflictHunks: { word: number[] | null; line: number[] } = {
			word: [1],
			line: [0],
		},
		hasConflicts = true,
		branchMarkdown = "One and theirs.",
		reviewerUserId = "reviewer-1",
	) {
		convex.branches = [
			{
				_id: "branch",
				reviewerUserId,
				reviewerName:
					reviewerUserId === AI_REVIEWER_AUTHOR_ID ? "AI · GLM 5.2" : "Ada",
				nodeCount: 1,
				updatedAt: 0,
			},
		];
		convex.diff = {
			currentMarkdown: "Uno and mine.",
			branchMarkdown,
			conflictHunks,
			hasConflicts,
			mergeable: true,
			reviewed,
		};
		const host = document.body.appendChild(document.createElement("div"));
		root = createRoot(host);
		await act(async () =>
			root?.render(
				<ReviewSurface
					documentId={"doc" as Id<"documents">}
					open
					onClose={vi.fn()}
				/>,
			),
		);
	}

	async function press(label: string) {
		const button = [...document.querySelectorAll("button")].find(
			(b) => (b.getAttribute("aria-label") ?? b.textContent)?.trim() === label,
		);
		if (!button) throw new Error(`no button: ${label}`);
		await act(async () => button.click());
	}

	it("sends a conflicting change only once the owner turns it on, with the heads on screen, and shows a refusal", async () => {
		await show();
		await press("Accept all");
		expect(convex.mutate).not.toHaveBeenCalled();

		await press("Review each change");
		convex.mutate.mockRejectedValueOnce(
			new ConvexError({ code: "review_changed", message: "It changed." }),
		);
		await press("Accept 1");
		expect(convex.mutate).toHaveBeenLastCalledWith("review:acceptHunks", {
			documentId: "doc",
			branchId: "branch",
			granularity: "word",
			acceptedHunks: [0],
			acceptedConflicts: [],
			reviewed,
		});
		expect(document.body.textContent).toContain("It changed.");

		await press("Accept conflicting change 2");
		await press("Accept all");
		expect(convex.mutate).toHaveBeenLastCalledWith(
			"review:acceptHunks",
			expect.objectContaining({
				acceptedHunks: [0, 1],
				acceptedConflicts: [1],
			}),
		);
	});

	it("shows and sends lines when there are too many changes to review word by word", async () => {
		await show({ word: null, line: [0] });
		expect(document.body.textContent).toContain("shows whole lines");
		await press("Review each change");
		await press("Accept conflicting change 1");
		await press("Accept all");
		expect(convex.mutate).toHaveBeenLastCalledWith(
			"review:acceptHunks",
			expect.objectContaining({
				granularity: "line",
				acceptedHunks: [0],
				acceptedConflicts: [0],
			}),
		);
	});

	it("lets the owner accept a draft whose conflicts leave the text as it is", async () => {
		await show({ word: [], line: [] }, true, "One and mine.");
		await press("Review each change");
		await press("Accept all");
		expect(convex.mutate).toHaveBeenLastCalledWith(
			"review:acceptHunks",
			expect.objectContaining({ acceptedHunks: [0], acceptedConflicts: [] }),
		);
	});

	it("does not say the owner edited text they never touched", async () => {
		await show({ word: null, line: [0] }, false);
		expect(document.body.textContent).not.toContain("you also edited");
		await press("Review each change");
		expect(document.body.textContent).toContain("1 change needs your choice.");
		await press("Accept change 1");
	});

	it("routes AI review branch accepts through the validated actions and shows refusals", async () => {
		await show(
			{ word: [], line: [] },
			false,
			"One and theirs.",
			AI_REVIEWER_AUTHOR_ID,
		);
		await press("Accept all");
		expect(convex.action).toHaveBeenLastCalledWith("ai/review:acceptBranch", {
			documentId: "doc",
			branchId: "branch",
			reviewed,
		});
		expect(convex.mutate).not.toHaveBeenCalled();

		await press("Review each change");
		await press("Reject change 2");
		convex.action.mockRejectedValueOnce(
			new ConvexError({
				code: "review_unsafe_edit",
				message:
					"This selection would add a link, image, HTML, or broken formatting, so nothing was applied.",
			}),
		);
		await press("Accept 1");
		expect(convex.action).toHaveBeenLastCalledWith("ai/review:acceptHunks", {
			documentId: "doc",
			branchId: "branch",
			granularity: "word",
			acceptedHunks: [0],
			acceptedConflicts: [],
			reviewed,
		});
		expect(document.body.textContent).toContain(
			"This selection would add a link, image, HTML, or broken formatting, so nothing was applied.",
		);
		expect(convex.mutate).not.toHaveBeenCalled();
	});

	it("holds the focus while it is open, and gives it back when its opener is gone", async () => {
		convex.branches = [];
		const opener = document.body.appendChild(document.createElement("button"));
		const list = document.body.appendChild(document.createElement("div"));
		list.tabIndex = -1;
		root = createRoot(document.body.appendChild(document.createElement("div")));
		const render = (open: boolean) =>
			act(async () =>
				root?.render(
					<ReviewSurface
						documentId={"doc" as Id<"documents">}
						open={open}
						onClose={vi.fn()}
						returnFocusTo={{ current: list }}
					/>,
				),
			);
		const pressTab = () =>
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));

		await render(false);
		opener.focus();
		await render(true);
		const dialog = document.querySelector("[role=dialog]");
		expect(document.activeElement).toBe(dialog);
		for (let presses = 0; presses < 3; presses++) {
			pressTab();
			expect(dialog?.contains(document.activeElement)).toBe(true);
			expect(document.activeElement).not.toBe(dialog);
		}
		opener.remove();
		await render(false);
		expect(document.activeElement).toBe(list);

		await render(true);
		await render(false);
		expect(document.activeElement).toBe(list);
	});

	it("disables Accept 0 in per-hunk mode with helper text and lets the owner dismiss errors", async () => {
		await show({ word: [], line: [] }, false, "One and theirs.");
		await press("Review each change");
		await press("Reject change 1");
		await press("Reject change 2");

		const acceptZero = [...document.querySelectorAll("button")].find(
			(b) => b.textContent?.trim() === "Accept 0",
		);
		expect(acceptZero?.hasAttribute("disabled")).toBe(true);
		expect(document.body.textContent).toContain(
			"Select at least one change, or choose Reject.",
		);
		await act(async () => acceptZero?.click());
		expect(convex.mutate).not.toHaveBeenCalled();
	});

	it("offers Share this draft in the empty state when onShare is provided", async () => {
		convex.branches = [];
		const onShare = vi.fn();
		const host = document.body.appendChild(document.createElement("div"));
		root = createRoot(host);
		await act(async () =>
			root?.render(
				<ReviewSurface
					documentId={"doc" as Id<"documents">}
					open
					onClose={vi.fn()}
					onShare={onShare}
				/>,
			),
		);
		await press("Share this draft");
		expect(onShare).toHaveBeenCalledTimes(1);
	});
});
