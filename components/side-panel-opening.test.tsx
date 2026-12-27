import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { SidePanelOpening } from "./side-panel-opening";

const imports = vi.hoisted((): PromiseWithResolvers<object>[] => []);
vi.mock("@/lib/studio/load", async () => {
	const { lazyModule } = await import("@/lib/loading/lazy-module");
	return {
		studioPanels: lazyModule(() => {
			const next = Promise.withResolvers<object>();
			imports.push(next);
			return next.promise;
		}),
	};
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each([
	true,
	false,
])("leaves Escape to an input method that is composing, with isTask %s", async (isTask) => {
	const host = document.body.appendChild(document.createElement("div"));
	const draft = host.appendChild(document.createElement("div"));
	draft.setAttribute("contenteditable", "true");
	draft.focus();
	const root = createRoot(host.appendChild(document.createElement("div")));
	onTestFinished(() => {
		act(() => root.unmount());
		host.remove();
	});
	const onClose = vi.fn();
	act(() =>
		root.render(
			<SidePanelOpening isTask={isTask} takesFocus onClose={onClose} />,
		),
	);
	const pressEscape = (isComposing: boolean) => {
		const event = new KeyboardEvent("keydown", {
			key: "Escape",
			bubbles: true,
			cancelable: true,
			isComposing,
		});
		act(() => {
			document.activeElement?.dispatchEvent(event);
		});
		return event.defaultPrevented;
	};
	expect(host.querySelector("aside")?.contains(document.activeElement)).toBe(
		true,
	);

	expect(pressEscape(true)).toBe(false);
	expect(onClose).not.toHaveBeenCalled();
	expect(pressEscape(false)).toBe(true);
	expect(onClose).toHaveBeenCalledTimes(1);
});

it("holds the keys and Escape again after the writer tries again", async () => {
	const host = document.body.appendChild(document.createElement("div"));
	const draft = host.appendChild(document.createElement("div"));
	draft.setAttribute("contenteditable", "true");
	draft.tabIndex = 0;
	draft.focus();
	const root = createRoot(host.appendChild(document.createElement("div")));
	onTestFinished(() => {
		act(() => root.unmount());
		host.remove();
	});
	const onClose = vi.fn();
	const press = (key: string) => {
		const event = new KeyboardEvent("keydown", {
			key,
			bubbles: true,
			cancelable: true,
		});
		act(() => {
			draft.dispatchEvent(event);
		});
		return event.defaultPrevented;
	};
	act(() =>
		root.render(<SidePanelOpening isTask takesFocus onClose={onClose} />),
	);
	expect(document.activeElement).not.toBe(draft);
	expect(press("a")).toBe(true);

	await act(async () => imports[0]?.reject(new Error("offline")));
	expect(document.activeElement).toBe(draft);
	expect(press("a")).toBe(false);

	const retry = [...host.querySelectorAll("button")].find(
		(button) => button.textContent === "Try again",
	);
	act(() => retry?.click());
	expect(imports).toHaveLength(2);
	expect(document.activeElement).not.toBe(draft);
	act(() => draft.focus());
	expect(document.activeElement).not.toBe(draft);
	expect(press("a")).toBe(true);

	expect(onClose).not.toHaveBeenCalled();
	expect(press("Escape")).toBe(true);
	expect(onClose).toHaveBeenCalledTimes(1);
});
