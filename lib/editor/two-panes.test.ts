import type { EditorView } from "prosemirror-view";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { BridgeSession } from "@/lib/bridge/coordinator";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import {
	CodeMirrorEditor,
	type CodeMirrorEditorHandle,
} from "./codemirror/editor";
import { MilkdownEditor, type MilkdownEditorHandle } from "./milkdown";

const DOC = "d" as Id<"documents">;
const SETTLED = 350;

let root: Root | null = null;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
	await act(async () => root?.unmount());
	document.body.replaceChildren();
});

const wait = (ms: number) =>
	act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

async function openBoth(saved: string) {
	const registry = new DocumentModelRegistry();
	const richRef = createRef<MilkdownEditorHandle>();
	const cmRef = createRef<CodeMirrorEditorHandle>();
	const bridgeSession = new BridgeSession(saved);
	const recorded: string[] = [];
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () => {
		root?.render([
			createElement(MilkdownEditor, {
				key: "rich",
				ref: richRef,
				bridgeSession,
				onChange: () =>
					recorded.push(richRef.current?.getCanonicalMarkdown() ?? ""),
			}),
			createElement(CodeMirrorEditor, {
				key: "raw",
				ref: cmRef,
				bridgeSession,
				vimEnabled: false,
				onChange: () =>
					recorded.push(cmRef.current?.getCanonicalMarkdown() ?? ""),
			}),
		]);
	});
	registry.acquire(DOC);
	registry.registerPane(DOC, { paneId: "1", mode: "rich", richRef, cmRef });
	registry.registerPane(DOC, { paneId: "2", mode: "raw", richRef, cmRef });
	registry.setBridge(DOC, bridgeSession);
	const rich = richRef.current;
	const raw = cmRef.current;
	if (!rich || !raw) throw new Error("no editors");
	for (let i = 0; i < 100 && !registry.wireBridge(DOC); i++) await wait(10);
	for (const handle of [rich, raw]) handle.seed(saved, { programmatic: true });
	await wait(60);

	const pmView = rich.getPmView() as EditorView;
	const cmView = raw.getCmView();
	if (!cmView) throw new Error("no raw view");
	return {
		rich,
		raw,
		recorded,
		texts: () => [rich.getCanonicalMarkdown(), raw.getCanonicalMarkdown()],
		typeInRich: (text: string, at: number) =>
			pmView.dispatch(pmView.state.tr.insertText(text, at)),
		typeInRaw(from: string, to: string) {
			const at = cmView.state.doc.toString().indexOf(from);
			cmView.dispatch({
				changes: { from: at, to: at + from.length, insert: to },
			});
		},
	};
}

it("keeps the words typed in Raw just after an edit in Rich", async () => {
	const { typeInRich, typeInRaw, texts, recorded } = await openBoth("Hello.\n");
	typeInRich("A", 6);
	typeInRaw("Hello", "HelloB");
	await wait(SETTLED);
	expect(texts()).toEqual(["HelloB.\n", "HelloB.\n"]);
	expect(recorded).toEqual(["HelloA.\n", "HelloB.\n"]);
});

it("keeps the words typed in Rich while an older Raw edit is on its way", async () => {
	const { typeInRich, typeInRaw, texts } = await openBoth("Hello.\n");
	typeInRaw("Hello", "Hello1");
	typeInRaw("Hello1", "Hello12");
	typeInRaw("Hello12", "Hello1");
	typeInRich("A", 7);
	await wait(SETTLED);
	expect(texts()).toEqual(["Hello1A.\n", "Hello1A.\n"]);
});

it("never brings back typed text after a seed replaced it", async () => {
	const { rich, raw, typeInRich, typeInRaw, texts, recorded } =
		await openBoth("Hello.\n");
	typeInRich("A", 6);
	await wait(SETTLED);
	typeInRich("B", 7);
	rich.seed("From history.\n", { programmatic: true });
	raw.seed("From history.\n", { programmatic: true });
	await wait(SETTLED);
	expect(texts()).toEqual(["From history.\n", "From history.\n"]);
	expect(recorded.at(-1)).toBe("HelloAB.\n");

	typeInRaw("From", "Text from");
	typeInRaw("Text", "Words");
	raw.seed("Again.\n", { programmatic: true });
	rich.seed("Again.\n", { programmatic: true });
	await wait(SETTLED);
	expect(texts()).toEqual(["Again.\n", "Again.\n"]);
});

it("keeps a header edited in Raw when Rich is edited next", async () => {
	const { typeInRich, typeInRaw, texts } = await openBoth(
		"---\ntitle: Old\n---\n\nHello.\n",
	);
	typeInRaw("Old", "New");
	await wait(SETTLED);
	typeInRich("A", 6);
	await wait(SETTLED);
	const edited = "---\ntitle: New\n---\n\nHelloA.\n";
	expect(texts()).toEqual([edited, edited]);
});
