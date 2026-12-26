import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { SidePanel } from "./side-panel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot>;

afterEach(async () => {
	await act(async () => root.unmount());
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

it("keeps the draft on screen when a side tool fails, and opens the tool again on request", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	let isBroken = true;
	function Tool() {
		if (isBroken) throw new Error("Maximum call stack size exceeded");
		return <p>All edits</p>;
	}
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () =>
		root.render(
			<>
				<main>My draft</main>
				<SidePanel
					tool="history"
					tools={["outline", "history"]}
					bodies={{ history: <Tool /> }}
					task={null}
					onToolChange={vi.fn()}
					onClose={vi.fn()}
				/>
			</>,
		),
	);
	expect(document.querySelector("main")?.textContent).toBe("My draft");
	expect(document.querySelector("[role=alert]")?.textContent).toContain(
		"History couldn’t open. Your draft is still here.",
	);

	isBroken = false;
	const retry = [...document.querySelectorAll("button")].find(
		(button) => button.textContent === "Try again",
	);
	await act(async () => retry?.click());
	expect(document.body.textContent).toContain("All edits");
	expect(document.querySelector("[role=alert]")).toBeNull();
});
