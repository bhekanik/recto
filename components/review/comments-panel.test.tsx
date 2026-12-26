import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";

const mocks = vi.hoisted(() => ({ addComment: vi.fn(), toast: vi.fn() }));

vi.mock("convex/react", () => ({
	useConvex: () => null,
	useMutation: () => mocks.addComment,
	useQuery_experimental: () => ({ status: "success", data: [] }),
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "reviewer" }) }));
vi.mock("@/lib/ui/toast", () => ({ toast: mocks.toast }));

import { CommentsPanel } from "./comments-panel";

describe("CommentsPanel", () => {
	it("keeps a refused comment in its box and shows the reason", async () => {
		(
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT = true;
		const reason = "This draft has reached its limit of comments.";
		mocks.addComment.mockRejectedValue(
			new ConvexError({ code: "comments_full", message: reason }),
		);
		const onClearDraft = vi.fn();
		const container = document.body.appendChild(document.createElement("div"));
		const root = createRoot(container);
		act(() => {
			root.render(
				<CommentsPanel
					documentId={"draft" as Id<"documents">}
					isOwner={false}
					draft={{
						anchor: { quote: "text", prefix: "", suffix: "", offsetHint: 0 },
					}}
					focusedCommentId={null}
					onClearFocusedComment={vi.fn()}
					onClearDraft={onClearDraft}
					onJumpToComment={vi.fn()}
				/>,
			);
		});
		const box = container.querySelector("textarea");
		if (!box) throw new Error("no comment box");
		act(() => {
			Object.getOwnPropertyDescriptor(
				HTMLTextAreaElement.prototype,
				"value",
			)?.set?.call(box, "My long note");
			box.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const post = [...container.querySelectorAll("button")].find(
			(button) => button.textContent === "Comment",
		);
		await act(async () => post?.click());

		expect(mocks.toast).toHaveBeenCalledWith(reason, "error");
		expect(box.value).toBe("My long note");
		expect(onClearDraft).not.toHaveBeenCalled();
		act(() => root.unmount());
		container.remove();
	});
});
