import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { studioMenus } from "@/lib/studio/load";

import { LazyPopover } from "./lazy-popover";

vi.mock("@/components/studio-menus", () => import("@/components/ui/popover"));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Menu() {
	const [open, setOpen] = useState(false);
	return (
		<LazyPopover
			open={open}
			onOpenChange={setOpen}
			trigger={
				<button type="button" aria-label="Account">
					A
				</button>
			}
		>
			{() => <p>Sign out</p>}
		</LazyPopover>
	);
}

it("shows a real button at once and opens the menu on the first click", async () => {
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	onTestFinished(() => {
		act(() => root.unmount());
		host.remove();
	});
	act(() => root.render(<Menu />));
	const trigger = () => host.querySelector("button");

	expect(studioMenus.get()).toBeNull();
	expect(trigger()?.getAttribute("aria-label")).toBe("Account");
	expect(trigger()?.getAttribute("aria-haspopup")).toBe("dialog");
	expect(trigger()?.getAttribute("aria-expanded")).toBe("false");

	await act(async () => {
		trigger()?.click();
		await studioMenus.load();
	});

	expect(host.textContent).toContain("Sign out");
	expect(host.querySelectorAll("button")).toHaveLength(1);
	expect(trigger()?.getAttribute("aria-label")).toBe("Account");
	expect(trigger()?.getAttribute("aria-expanded")).toBe("true");
});
