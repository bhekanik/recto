import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { RelatedPassagesPanel } from "./related-passages-panel";

const findRelated = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/use-rag", () => ({ useRag: () => ({ findRelated }) }));

describe("a related passages search that fails", () => {
	let root: ReturnType<typeof createRoot> | null = null;
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

	afterEach(async () => {
		await act(async () => root?.unmount());
		document.body.replaceChildren();
	});

	async function render() {
		const container = document.createElement("div");
		document.body.append(container);
		root = createRoot(container);
		await act(async () =>
			root?.render(
				<RelatedPassagesPanel
					activeDocumentId={"doc" as Id<"documents">}
					getSourceMarkdown={() => "Text."}
					getQueryText={() => "Text."}
					getSourceNodeId={() => "n1"}
					onOpenPassage={vi.fn()}
					onRefresh={vi.fn(async () => {})}
				/>,
			),
		);
		return container;
	}

	it("never shows raw server text", async () => {
		findRelated.mockRejectedValue(
			new Error("[CONVEX A(ai/embed:run)] [Request ID: 1] Server Error"),
		);
		const text = (await render()).textContent;
		expect(text).not.toContain("CONVEX");
		expect(text).toContain("Try again in a moment.");
	});

	it("shows the reason the server gives", async () => {
		findRelated.mockRejectedValue(
			new ConvexError({
				code: "quota",
				message: "Assist is used up for today.",
			}),
		);
		expect((await render()).textContent).toContain(
			"Assist is used up for today.",
		);
	});
});
