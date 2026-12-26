import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { assistFlag } from "@/lib/ai/summon";
import { commentingFlag } from "@/lib/review/summon";
import { SelectionToolbar } from "./selection-toolbar";

afterEach(() => {
	assistFlag.set(false);
	commentingFlag.set(false);
});

it("offers Rewrite and Add comment only while they are available", async () => {
	const host = document.createElement("div");
	const root = createRoot(host);
	const offered = () =>
		["Add comment", "Rewrite"].filter((name) =>
			host.querySelector(`[aria-label="${name}"]`),
		);
	await act(async () => root.render(<SelectionToolbar />));
	expect(offered()).toEqual([]);

	await act(async () => {
		assistFlag.set(true);
		commentingFlag.set(true);
	});
	expect(offered()).toEqual(["Add comment", "Rewrite"]);

	await act(async () => assistFlag.set(false));
	expect(offered()).toEqual(["Add comment"]);
	await act(async () => root.unmount());
});
