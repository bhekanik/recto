import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { lazyModule } from "@/lib/loading/lazy-module";

import { LazyPopover } from "./lazy-popover";

const menus = vi.hoisted(() => ({
	release: () => {},
}));
vi.mock("@/lib/studio/load", () => ({
	studioMenus: {
		get: () => module.get(),
		load: () => module.load(),
		subscribe: (listener: () => void) => module.subscribe(listener),
	},
}));

let module = lazyModule(() => import("@/components/ui/popover"));
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

function Menu({ name, children }: { name: string; children: string }) {
	const [open, setOpen] = useState(false);
	return (
		<LazyPopover
			open={open}
			onOpenChange={setOpen}
			trigger={<button type="button" aria-label={name} />}
		>
			{() => <p>{children}</p>}
		</LazyPopover>
	);
}

beforeEach(async () => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const popover = await import("@/components/ui/popover");
	const gate = Promise.withResolvers<typeof popover>();
	menus.release = () => gate.resolve(popover);
	module = lazyModule(() => gate.promise);
	host = document.body.appendChild(document.createElement("div"));
	root = createRoot(host);
	act(() =>
		root.render(
			<>
				<Menu name="Account">Sign out</Menu>
				<Menu name="View options">Typewriter</Menu>
				<div contentEditable suppressContentEditableWarning />
				<div role="dialog">
					<input aria-label="Commands" />
				</div>
				<input aria-label="Find" />
			</>,
		),
	);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

function find(selector: string): HTMLElement {
	const found = host.querySelector<HTMLElement>(selector);
	if (!found) throw new Error(`${selector} is not there`);
	return found;
}
const trigger = (name: string) => find(`button[aria-label="${name}"]`);
const isExpanded = (name: string) =>
	trigger(name).getAttribute("aria-expanded") === "true";
const press = (target: HTMLElement) =>
	act(() => {
		target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		target.focus();
		target.click();
	});
const arrive = () => act(async () => menus.release());

it("shows a real button at once and opens the menu on the first click", async () => {
	expect(trigger("Account").getAttribute("aria-haspopup")).toBe("dialog");
	expect(isExpanded("Account")).toBe(false);

	press(trigger("Account"));
	expect(isExpanded("Account")).toBe(true);
	await arrive();

	expect(host.textContent).toContain("Sign out");
	expect(host.querySelectorAll("button")).toHaveLength(2);
	expect(isExpanded("Account")).toBe(true);
});

it.each([
	["a second click on its button", () => press(trigger("Account"))],
	["a click in the draft", () => press(find("[contenteditable]"))],
	["a dialog that takes the focus", () => act(() => find("input").focus())],
	[
		"a field that takes the focus",
		() => act(() => find("[aria-label=Find]").focus()),
	],
])("does not open the menu after %s", async (_, dismiss) => {
	press(trigger("Account"));
	dismiss();
	const focused = document.activeElement;
	expect(isExpanded("Account")).toBe(false);

	await arrive();

	expect(host.textContent).toBe("");
	expect(document.activeElement).toBe(focused);
});

it("opens only the last menu that was clicked", async () => {
	press(trigger("Account"));
	press(trigger("View options"));
	expect(isExpanded("Account")).toBe(false);

	await arrive();

	expect(host.textContent).toBe("Typewriter");
	expect(isExpanded("View options")).toBe(true);
});
