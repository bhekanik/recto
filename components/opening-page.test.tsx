import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { OpeningPage, SLOW_OPEN_MS } from "./opening-page";

let root: Root;

beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.useFakeTimers();
	root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
	act(() => root.unmount());
	document.body.replaceChildren();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("says so, with a way on, when Recto cannot open for a while", () => {
	act(() => root.render(createElement(OpeningPage)));
	expect(document.body.textContent).toBe("");

	act(() => vi.advanceTimersByTime(SLOW_OPEN_MS));
	expect(document.querySelector("h1")?.textContent).toBe(
		"Recto is slow to open",
	);
	expect(document.querySelector("button")?.textContent).toBe("Reload the page");
	expect(document.querySelector("a")).toBeNull();
});
