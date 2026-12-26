import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssistKeyDialog } from "./assist-key-dialog";

const saveKey = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());

vi.mock("convex/react", () => ({
	useAction: () => saveKey,
	useMutation: () => vi.fn(),
}));
vi.mock("@/lib/ui/toast", () => ({ toast }));

describe("AssistKeyDialog", () => {
	beforeEach(() => {
		Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
			value: true,
			configurable: true,
		});
		document.body.innerHTML = "";
	});

	it("does not claim to have saved a key that another window replaced", async () => {
		saveKey.mockResolvedValue({ saved: false, superseded: true });
		const onOpenChange = vi.fn();
		const host = document.body.appendChild(document.createElement("div"));
		const root = createRoot(host);
		await act(async () =>
			root.render(
				<AssistKeyDialog
					open
					savedLast4={null}
					returnFocus={() => null}
					onOpenChange={onOpenChange}
				/>,
			),
		);
		const input = document.querySelector<HTMLInputElement>("#assist-key");
		const setValue = Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			setValue?.call(input, "sk-or-v1-test");
			input?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => input?.form?.requestSubmit());

		expect(saveKey).toHaveBeenCalledWith({ apiKey: "sk-or-v1-test" });
		expect(document.querySelector('[role="alert"]')?.textContent).toContain(
			"was not saved",
		);
		expect(toast).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();
		await act(async () => root.unmount());
	});
});
