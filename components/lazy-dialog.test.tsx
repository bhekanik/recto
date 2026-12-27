import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { lazyModule } from "@/lib/loading/lazy-module";

import { LazyDialog } from "./lazy-dialog";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ui/toast", () => ({ toast }));

type Loaded = { label: string };

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	vi.useFakeTimers();
	toast.mockClear();
});
afterEach(() => vi.useRealTimers());

function mount() {
	const imports: PromiseWithResolvers<Loaded>[] = [];
	const module = lazyModule(() => {
		const next = Promise.withResolvers<Loaded>();
		imports.push(next);
		return next.promise;
	});
	const host = document.body.appendChild(document.createElement("div"));
	const draft = host.appendChild(document.createElement("div"));
	draft.setAttribute("contenteditable", "true");
	draft.tabIndex = 0;
	draft.focus();
	const typed: string[] = [];
	draft.addEventListener("keydown", (event) => typed.push(event.key));
	const root = createRoot(host.appendChild(document.createElement("div")));
	const onClose = vi.fn(() => show(false));
	function show(open: boolean) {
		act(() =>
			root.render(
				<LazyDialog module={module} open={open} onClose={onClose}>
					{({ label }) => (open ? <p>{label}</p> : null)}
				</LazyDialog>,
			),
		);
	}
	onTestFinished(() => {
		act(() => root.unmount());
		host.remove();
	});
	return {
		draft,
		host,
		imports,
		onClose,
		show,
		typed,
		press(key: string, init: KeyboardEventInit = {}) {
			const event = new KeyboardEvent("keydown", {
				key,
				bubbles: true,
				cancelable: true,
				...init,
			});
			act(() => {
				draft.dispatchEvent(event);
			});
			return event;
		},
	};
}

it("does not load anything while the dialog is closed", () => {
	const page = mount();
	page.show(false);

	expect(page.imports).toHaveLength(0);
	expect(page.press("a").defaultPrevented).toBe(false);
});

it("opens the dialog when its code arrives and keeps keys out of the draft until then", async () => {
	const page = mount();
	page.show(true);

	expect(page.press("a").defaultPrevented).toBe(true);
	expect(page.press("r", { metaKey: true }).defaultPrevented).toBe(false);
	expect(page.typed).toEqual(["r"]);

	await act(async () => page.imports[0]?.resolve({ label: "Commands" }));

	expect(page.host.textContent).toContain("Commands");
	expect(page.press("b").defaultPrevented).toBe(false);
	expect(page.onClose).not.toHaveBeenCalled();
});

it("holds the focus outside the draft until the dialog can take it", async () => {
	const page = mount();
	page.show(true);
	const waiting = page.host.querySelector("[role=status]");
	expect(document.activeElement).toBe(waiting);

	act(() => page.draft.focus());
	expect(document.activeElement).toBe(waiting);

	await act(async () => page.imports[0]?.resolve({ label: "Commands" }));
	expect(document.activeElement).toBe(page.draft);
});

it("gives the focus back to the last field that asked for it", () => {
	const page = mount();
	const title = page.host.appendChild(document.createElement("input"));
	page.show(true);
	act(() => title.focus());
	expect(document.activeElement).not.toBe(title);

	page.press("Escape");

	expect(document.activeElement).toBe(title);
});

it("leaves Escape to an input method that is composing", () => {
	const page = mount();
	page.show(true);
	const event = page.press("Escape", { isComposing: true });

	expect(event.defaultPrevented).toBe(false);
	expect(page.onClose).not.toHaveBeenCalled();
});

it("says that it is opening only when the load is slow", () => {
	const page = mount();
	page.show(true);
	expect(page.host.textContent).toBe("");

	act(() => vi.advanceTimersByTime(400));

	expect(page.host.querySelector("[role=status]")?.textContent).toBe(
		"Opening…",
	);
});

it("lets Escape cancel, so the dialog does not open later", async () => {
	const page = mount();
	page.show(true);
	page.press("Escape");
	expect(page.onClose).toHaveBeenCalledTimes(1);
	expect(document.activeElement).toBe(page.draft);

	await act(async () => page.imports[0]?.resolve({ label: "Commands" }));

	expect(page.host.textContent).toBe("");
	expect(page.press("a").defaultPrevented).toBe(false);
});

it("says that the load failed, gives the keys back and tries again next time", async () => {
	const page = mount();
	page.show(true);
	await act(async () => page.imports[0]?.reject(new Error("offline")));

	expect(toast).toHaveBeenCalledWith(
		"That did not open. Check your connection, then try again.",
		"error",
	);
	expect(page.onClose).toHaveBeenCalledTimes(1);
	expect(document.activeElement).toBe(page.draft);
	expect(page.press("a").defaultPrevented).toBe(false);

	page.show(true);
	await act(async () => page.imports[1]?.resolve({ label: "Commands" }));

	expect(page.host.textContent).toContain("Commands");
});

it("does not report a failure after the writer cancelled", async () => {
	const page = mount();
	page.show(true);
	page.press("Escape");
	await act(async () => page.imports[0]?.reject(new Error("offline")));

	expect(toast).not.toHaveBeenCalled();
	expect(page.onClose).toHaveBeenCalledTimes(1);
});

it("closes the older of two dialogs that are both loading", async () => {
	const first = mount();
	const second = mount();
	first.draft.focus();
	first.show(true);
	second.show(true);
	expect(first.onClose).toHaveBeenCalledTimes(1);

	second.press("Escape");

	expect(first.onClose).toHaveBeenCalledTimes(1);
	expect(second.onClose).toHaveBeenCalledTimes(1);
	await act(async () => {
		first.imports[0]?.resolve({ label: "Commands" });
		second.imports[0]?.resolve({ label: "Documents" });
	});
	expect(document.body.textContent).toBe("");
});

it("gives way to a loaded dialog that takes the focus", () => {
	const page = mount();
	const palette = page.host.appendChild(document.createElement("div"));
	palette.setAttribute("role", "dialog");
	const query = palette.appendChild(document.createElement("input"));
	page.show(true);

	act(() => query.focus());

	expect(document.activeElement).toBe(query);
	expect(page.onClose).toHaveBeenCalledTimes(1);
	expect(page.press("a").defaultPrevented).toBe(false);
});
