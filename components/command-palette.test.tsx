import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { CommandPalette } from "./command-palette";

let root: ReturnType<typeof createRoot> | null = null;

afterEach(async () => {
	await act(async () => root?.unmount());
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

it("opens the heading list from the palette, ready to type in", async () => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	Element.prototype.scrollIntoView ??= () => {};
	Element.prototype.scrollTo ??= () => {};

	function Harness() {
		const [open, setOpen] = useState(true);
		const [scope, setScope] = useState<"all" | "headings">("all");
		return (
			<CommandPalette
				open={open}
				onOpenChange={setOpen}
				scope={scope}
				initialQuery=""
				documents={[]}
				headings={[{ text: "What the timetable knew", depth: 2, index: 0 }]}
				state={{}}
				whyUnavailable={() => null}
				onRunAction={() => {
					setScope("headings");
					setOpen(true);
				}}
				onOpenDocument={() => {}}
				onJumpToHeading={() => {}}
			/>
		);
	}

	const container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	await act(async () => root?.render(<Harness />));
	const command = [
		...document.querySelectorAll<HTMLElement>("[role=option]"),
	].find((item) => item.textContent?.startsWith("Go to heading"));
	await act(async () => command?.click());

	expect(document.querySelector("[role=option]")?.textContent).toContain(
		"What the timetable knew",
	);
	expect(document.activeElement?.getAttribute("placeholder")).toBe(
		"Go to heading…",
	);
});
