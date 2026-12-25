import { getFunctionName } from "convex/server";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";

const NEWEST = "docNodes:newestPosition";
const answers = new Map<string, unknown>();

vi.mock("convex/react", () => ({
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

	await show(B);
	expect(seen).toBeUndefined();
	act(() => root.unmount());
});
