import { createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { BridgeSession } from "@/lib/bridge/coordinator";
import { CodeMirrorEditor, type CodeMirrorEditorHandle } from "./editor";

afterEach(() => document.body.replaceChildren());

it("reports typed text for saving when the other pane can't show it", async () => {
	const session = new BridgeSession("");
	vi.spyOn(session, "handleRawUpdate").mockImplementation(() => {
		throw new Error("the Rich pane is gone");
	});
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	const saved: string[] = [];
	const ref = createRef<CodeMirrorEditorHandle>();
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	root.render(
		createElement(CodeMirrorEditor, {
			ref,
			vimEnabled: false,
			bridgeSession: session,
			onChange: () => saved.push(ref.current?.getCanonicalMarkdown() ?? ""),
		}),
	);
	await vi.waitFor(() => expect(ref.current?.getCmView()).toBeTruthy());

	ref.current?.getCmView()?.dispatch({ changes: { from: 0, insert: "last" } });

	expect(saved).toEqual(["last\n"]);
	expect(logged).toHaveBeenCalled();
	root.unmount();
	logged.mockRestore();
});
