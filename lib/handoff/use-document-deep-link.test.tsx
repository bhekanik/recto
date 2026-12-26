import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import { answeringClient } from "@/lib/live-query/fake-server";

const DOC = "k57abcdefghijklmnop";
const page = vi.hoisted(() => ({
	answer: {} as object,
	documents: [] as { _id: string }[] | undefined,
	toasts: [] as string[],
}));
vi.mock("convex/react", () => ({
	useConvex: () => answeringClient,
	useQuery_experimental: ({ args }: { args: unknown }) =>
		args === "skip" ? { status: "pending" } : page.answer,
}));
vi.mock("@/lib/ui/toast", () => ({
	toast: (message: string) => page.toasts.push(message),
}));

const { useDocumentDeepLink } = await import("./use-document-deep-link");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function wait(ms: number) {
	for (let waited = 0; waited < ms; waited += 50) {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(50);
		});
	}
}

async function follow(link: string, change?: () => Promise<void>) {
	window.history.replaceState(null, "", `/?doc=${link}`);
	const opened: string[] = [];
	let isSettled = false;
	const setPaneDocument = (_paneId: string, id: string) => {
		opened.push(id);
	};
	function Page() {
		isSettled = useDocumentDeepLink({
			enabled: true,
			documents: page.documents,
			canOpenUnlisted: page.documents === undefined,
			activePaneId: "pane",
			setPaneDocument,
		});
		return null;
	}
	const root = createRoot(document.createElement("div"));
	await act(async () => root.render(<Page />));
	if (change) {
		await change();
		await act(async () => root.render(<Page />));
	}
	act(() => root.unmount());
	return { opened, isSettled, search: window.location.search };
}

afterEach(() => {
	page.toasts.length = 0;
	page.documents = [];
	window.history.replaceState(null, "", "/");
});

it.each([
	["is not a document id", "short", { status: "pending" }],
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

it("a link opens without the document list when the list failed", async () => {
	page.documents = undefined;
	page.answer = { status: "success", data: { role: "owner" } };
	expect(await follow(DOC)).toMatchObject({ opened: [DOC], isSettled: true });
});

it.each([
	["opens when the check works again", 0, [DOC], []],
	[
		"stays in the address when the check keeps failing, and is not called wrong",
		11_100,
		[],
		["Recto could not check that link. Reload the page to try it again."],
	],
])("a link whose check failed %s", async (_, ms, opened, toasts) => {
	vi.useFakeTimers();
	onTestFinished(() => void vi.useRealTimers());
	page.answer = { status: "error", error: new Error("Server Error") };
	const result = await follow(DOC, async () => {
		if (ms > 0) await wait(ms);
		else page.answer = { status: "success", data: { role: "commenter" } };
	});
	expect(result).toMatchObject({ opened, isSettled: true });
	expect(result.search).toBe(ms > 0 ? `?doc=${DOC}` : "");
	expect(page.toasts).toEqual(toasts);
});
