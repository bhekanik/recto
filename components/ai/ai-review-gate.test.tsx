import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAiReviewGate } from "@/lib/studio/use-ai-features";

describe("draft review feature gate", () => {
	let root: ReturnType<typeof createRoot> | null = null;
	const reset = vi.fn();
	const close = vi.fn();
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

	afterEach(async () => {
		await act(async () => root?.unmount());
		document.body.replaceChildren();
		vi.clearAllMocks();
	});

	function Harness({ enabled }: { enabled: boolean }) {
		useAiReviewGate(enabled, reset, close);
		return null;
	}

	it("shuts a review down once when Assist goes off, and not when it returns", async () => {
		const container = document.createElement("div");
		document.body.append(container);
		root = createRoot(container);
		const show = (enabled: boolean) =>
			act(async () =>
				root?.render(
					<StrictMode>
						<Harness enabled={enabled} />
					</StrictMode>,
				),
			);

		await show(true);
		expect(reset).not.toHaveBeenCalled();
		await show(false);
		expect(reset).toHaveBeenCalledOnce();
		expect(close).toHaveBeenCalledOnce();
		await show(true);
		expect(reset).toHaveBeenCalledOnce();
	});
});
