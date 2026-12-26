import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/lib/ui/toast";
import { Toaster } from "./toaster";

let root: Root;
let host: HTMLElement;

beforeEach(async () => {
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
	vi.useFakeTimers();
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root.render(<Toaster />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	vi.useRealTimers();
	document.body.innerHTML = "";
});

const show = (...args: Parameters<typeof toast>) =>
	act(async () => toast(...args));
const wait = (ms: number) =>
	act(async () => {
		vi.advanceTimersByTime(ms);
	});

describe("a toast with an action", () => {
	it("stays longer than a plain one", async () => {
		await show("Plain.");
		await show("Dismissed.", "info", { action: { label: "Undo", run() {} } });
		await wait(4000);
		expect(host.textContent).toBe("Dismissed.Undo");
		await wait(5000);
		expect(host.textContent).toBe("");
	});

	it("runs once, leaves, and gives the focus back", async () => {
		const field = document.createElement("input");
		document.body.append(field);
		field.focus();
		const run = vi.fn();
		await show("Dismissed.", "info", { action: { label: "Undo", run } });
		const undo = host.querySelector("button");
		await act(async () => {
			undo?.focus();
			undo?.click();
		});
		expect(run).toHaveBeenCalledOnce();
		expect(host.textContent).toBe("");
		expect(document.activeElement).toBe(field);
	});

	it("replaces the earlier toast with the same tag", async () => {
		await show("One.", "info", { tag: "undo" });
		await show("Two.", "info", { tag: "undo" });
		expect(host.textContent).toBe("Two.");
	});
});
