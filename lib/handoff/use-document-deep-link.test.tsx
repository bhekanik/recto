import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const DOC = "k57abcdefghijklmnop";
const page = vi.hoisted(() => ({
	answer: {} as object,
	toasts: [] as string[],
}));
vi.mock("convex/react", () => ({
	useQuery: () => {
		if ("error" in page.answer) throw page.answer.error;
		return "data" in page.answer ? page.answer.data : undefined;
	},
	useQuery_experimental: ({ args }: { args: unknown }) =>
		args === "skip" ? { status: "pending" } : page.answer,
}));
vi.mock("@/lib/ui/toast", () => ({
	toast: (message: string) => page.toasts.push(message),
}));

const { useDocumentDeepLink } = await import("./use-document-deep-link");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function follow(link: string) {
	window.history.replaceState(null, "", `/?doc=${link}`);
	const opened: string[] = [];
	let isSettled = false;
	const setPaneDocument = (_paneId: string, id: string) => {
		opened.push(id);
	};
	const documents: { _id: string }[] = [];
	function Page() {
		isSettled = useDocumentDeepLink({
			enabled: true,
			documents,
			activePaneId: "pane",
			setPaneDocument,
		});
		return null;
	}
	const root = createRoot(document.createElement("div"));
	await act(async () => root.render(<Page />));
	act(() => root.unmount());
	return { opened, isSettled, search: window.location.search };
}

afterEach(() => {
	page.toasts.length = 0;
	window.history.replaceState(null, "", "/");
});

it.each([
	["is not a document id", "short", { status: "pending" }],
	[
		"an older server refuses to read",
		DOC,
		{ status: "error", error: new Error("ArgumentValidationError") },
	],
	["opens nothing for this person", DOC, { status: "success", data: null }],
])("a link that %s leaves the studio as it was and says so", async (_, link, answer) => {
	page.answer = answer;
	expect(await follow(link)).toEqual({
		opened: [],
		isSettled: true,
		search: "",
	});
	expect(page.toasts).toEqual([
		expect.stringContaining("didn't open a document"),
	]);
});

it("a link to a shared document opens it", async () => {
	page.answer = { status: "success", data: { role: "commenter" } };
	expect(await follow(DOC)).toMatchObject({ opened: [DOC], isSettled: true });
	expect(page.toasts).toEqual([]);
});
