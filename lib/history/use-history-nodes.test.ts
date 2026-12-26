import { getFunctionName } from "convex/server";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";

const NEWEST = "docNodes:newestPosition";
const answers = new Map<string, unknown>();

vi.mock("convex/react", () => ({
	useConvex: () => null,
	useMutation: () => () => new Promise(() => {}),
	useQueries: (
		requests: Record<
			string,
			{ query: never; args: { documentId: string; after?: number } }
		>,
	) =>
		Object.fromEntries(
			Object.entries(requests).map(([key, { query, args }]) => {
				const name = getFunctionName(query);
				return [
					key,
					answers.get(`${args.documentId}/${name === NEWEST ? name : key}`),
				];
			}),
		),
}));

const { useHistoryNodes } = await import("./use-history-nodes");
const { useDocumentHistory } = await import("./use-document-history");

const node = (nodeId: string) => ({ nodeId });
const A = "doc-a" as Id<"documents">;
const B = "doc-b" as Id<"documents">;

it("exposes whole histories only, and keeps the last one while more loads", async () => {
	Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
	let seen: string[] | undefined;
	function Host({ documentId }: { documentId: Id<"documents"> }) {
		seen = useHistoryNodes(documentId)?.map((row) => row.nodeId);
		return null;
	}
	const root = createRoot(document.createElement("div"));
	const show = (documentId: Id<"documents">) =>
		act(async () => root.render(createElement(Host, { documentId })));

	answers.set(`${A}/0:open`, { nodes: [node("root")], next: 10 });
	await show(A);
	expect(seen).toBeUndefined();

	answers.set(`${A}/${NEWEST}`, 30);
	answers.set(`${A}/30:open`, { nodes: [], next: null });
	await show(A);
	expect(seen).toBeUndefined();

	answers.set(`${A}/10:30`, { nodes: [node("a"), node("b")], next: null });
	await show(A);
	expect(seen).toEqual(["root", "a", "b"]);

	answers.set(`${A}/30:open`, { nodes: [node("c")], next: 40 });
	await show(A);
	expect(seen).toEqual(["root", "a", "b"]);

	answers.set(`${A}/40:open`, { nodes: [node("d")], next: null });
	await show(A);
	expect(seen).toEqual(["root", "a", "b", "c", "d"]);

	answers.set(`${A}/10:30`, { nodes: [node("b")], next: null });
	answers.set(`${A}/0:open`, {
		nodes: [node("root"), node("b"), node("c")],
		next: null,
	});
	await show(A);
	expect(seen).toEqual(["root", "b", "c", "d"]);
	act(() => root.unmount());
});

it.each([
	["the hook is paused", null],
	["another document opens", B],
])("keeps the text whole when the history changes while %s", async (_name, away) => {
	Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
	answers.clear();
	const rootNode = {
		nodeId: "root",
		parentNodeId: null,
		patch: "",
		snapshot: "one",
		origin: "server",
		createdAt: 1,
	};
	const later = {
		nodeId: "later",
		parentNodeId: "root",
		patch: JSON.stringify({ from: 3, to: 3, insert: " two" }),
		origin: "other-device",
		createdAt: 2,
	};
	let text = "";
	const editor: EditorHandle = {
		seed: (markdown) => {
			text = markdown;
		},
		getCanonicalMarkdown: () => text,
		exportCaret: () => ({ offset: 0, anchor: 0, head: 0 }),
		importCaret: () => {},
		focus: () => {},
		isFocused: () => false,
		getRootElement: () => null,
		runFormat: () => {},
	};
	const getEditorHandle = () => editor;
	let history: ReturnType<typeof useDocumentHistory> | undefined;
	type Shown = {
		documentId: Id<"documents"> | null;
		head: string;
		markdown: string;
		recoveryReady: boolean;
	};
	function Host({ documentId, head, markdown, recoveryReady }: Shown) {
		history = useDocumentHistory({
			documentId: documentId ?? A,
			getEditorHandle,
			serverCurrentNodeId: head,
			serverMarkdown: markdown,
			serverUpdatedAt: 1,
			serverPointerRevision: 1,
			serverMarkdownHeadNodeId: head,
			enabled: documentId !== null,
			origin: "this-device",
			recoveryReady,
		});
		return null;
	}
	const root = createRoot(document.createElement("div"));
	const show = (shown: Shown) =>
		act(async () => root.render(createElement(Host, shown)));
	const opening = { head: "root", markdown: "one", recoveryReady: false };

	answers.set(`${A}/0:open`, { nodes: [rootNode], next: null });
	await show({ documentId: A, ...opening });
	answers.clear();
	await show({ documentId: away, ...opening });

	const returned = {
		documentId: A,
		head: "later",
		markdown: "one two three",
		recoveryReady: true,
	};
	await show(returned);
	text = "one two three four";
	await act(async () => {
		history?.recordChange();
		history?.flush();
	});
	answers.set(`${A}/0:open`, { nodes: [rootNode, later], next: null });
	await show(returned);
	await act(async () => history?.flush());

	const head = history?.currentNodeId;
	expect(head && history?.materializeAt(head)).toBe("one two three four");
	act(() => root.unmount());
});
