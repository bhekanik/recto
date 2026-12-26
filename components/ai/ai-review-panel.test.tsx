import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AiReviewState } from "@/lib/ai/use-ai-review";
import { AiReviewPanel } from "./ai-review-panel";

describe("the draft review result", () => {
	let root: ReturnType<typeof createRoot> | null = null;
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

	afterEach(async () => {
		await act(async () => root?.unmount());
		document.body.replaceChildren();
	});

	async function render(state: AiReviewState, error: string | null = null) {
		const container = document.createElement("div");
		document.body.append(container);
		root = createRoot(container);
		const reconcile = vi.fn(async () => {});
		const onRetry = vi.fn();
		await act(async () =>
			root?.render(
				<AiReviewPanel
					review={{ state, summary: null, error, reconcile }}
					onRetry={onRetry}
					onOpenReview={vi.fn()}
				/>,
			),
		);
		const press = async (label: string) => {
			const button = [...container.querySelectorAll("button")].find(
				(b) => b.textContent === label,
			);
			await act(async () => button?.click());
		};
		return { container, reconcile, onRetry, press };
	}

	it("never starts a review by being shown", async () => {
		const { onRetry, reconcile } = await render("loading");
		expect(onRetry).not.toHaveBeenCalled();
		expect(reconcile).not.toHaveBeenCalled();
	});

	it("explains a failure and offers another try", async () => {
		const { container, onRetry, press } = await render(
			"error",
			"The review failed.",
		);
		expect(container.querySelector("[role=alert]")?.textContent).toBe(
			"The review failed.",
		);
		await press("Try again");
		expect(onRetry).toHaveBeenCalledOnce();
	});

	it("checks an unknown outcome instead of starting another review", async () => {
		const { reconcile, onRetry, press } = await render(
			"outcome-unknown",
			"Check its status before starting another.",
		);
		await press("Check status");
		expect(reconcile).toHaveBeenCalledOnce();
		expect(onRetry).not.toHaveBeenCalled();
	});
});
