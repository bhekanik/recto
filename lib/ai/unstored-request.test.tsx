import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { HistoryController } from "@/lib/history/use-document-history";

const DOC_ID = "draft" as Id<"documents">;
const DRAFT = "A draft.\n";
const HALF_AN_HOUR = 30 * 60_000;
const server = vi.hoisted(() => {
	vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://recto.test");
	return { review: async (): Promise<void> => {} };
});

vi.mock("@clerk/nextjs", () => {
	const auth = { getToken: async () => "token" };
	return { useAuth: () => auth };
});
vi.mock("convex/react", () => {
	const convex = { query: async () => null };
	const mutate = async (name: string) =>
		name === "ai/runs:cancel"
			? { cancelled: false, reason: "not_found" }
			: { acknowledged: false };
	return {
		useConvex: () => convex,
		useAction: () => async () => await server.review(),
		useMutation:
			(mutation: Parameters<typeof getFunctionName>[0]) => async () =>
				await mutate(getFunctionName(mutation)),
	};
});

const { useAiReview } = await import("./use-ai-review");
const { useAiTransform } = await import("./use-ai-transform");

const controller = {
	currentNodeId: "head",
	getHeadNodeId: () => "head",
} as HistoryController;

type Request = {
	status: string;
	send: () => Promise<void>;
	checkStatus: () => Promise<void>;
};

function useReviewRequest(): Request {
	const { state, run, reconcile } = useAiReview({
		documentId: DOC_ID,
		getDocMarkdown: () => DRAFT,
		getSourceNodeId: () => "head",
	});
	return { status: state, send: run, checkStatus: reconcile };
}

function useTransformRequest(): Request {
	const { state, transform, reconcile } = useAiTransform({
		documentId: DOC_ID,
		getController: () => controller,
		getDocMarkdown: () => DRAFT,
		mode: "pending",
	});
	return {
		status: state.status,
		send: async () =>
			await transform({
				instruction: "Tighten",
				instructionLabel: "Tighten",
				snapshot: {
					sourceNodeId: "head",
					sourceMarkdown: DRAFT,
					range: { from: 0, to: 7 },
					selection: DRAFT.slice(0, 7),
				},
			}),
		checkStatus: reconcile,
	};
}

async function open(useRequest: () => Request) {
	let current: Request | undefined;
	function Host() {
		current = useRequest();
		return null;
	}
	const root = createRoot(document.createElement("div"));
	await act(async () => root.render(<Host />));
	const request = () => {
		if (!current) throw new Error("The request was not rendered.");
		return current;
	};
	return {
		status: () => request().status,
		send: async () => await act(async () => await request().send()),
		checkStatus: async () =>
			await act(async () => await request().checkStatus()),
		close: async () => await act(async () => root.unmount()),
	};
}

describe.each([
	{ name: "review", useRequest: useReviewRequest },
	{ name: "transform", useRequest: useTransformRequest },
])("a $name the server holds no record of", ({ useRequest }) => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
		vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	function answerWith(
		review: () => Promise<void>,
		transform: () => Promise<Response>,
	) {
		server.review = review;
		vi.stubGlobal("fetch", transform);
	}

	it("can run again at once after the server refused it", async () => {
		const refusal = {
			code: "request_in_progress",
			message: "Resolve the earlier AI request before starting another.",
		};
		answerWith(
			async () => {
				throw new ConvexError(refusal);
			},
			async () =>
				Response.json(
					{ error: refusal.message, code: refusal.code },
					{ status: 409 },
				),
		);
		const request = await open(useRequest);
		await request.send();
		await request.checkStatus();
		expect(request.status()).toBe("error");
		await request.close();
	});

	it("can run again once no action that got it can still be working", async () => {
		const lost = async () => {
			throw new TypeError("Connection lost");
		};
		answerWith(lost, lost);
		const request = await open(useRequest);
		await request.send();
		vi.setSystemTime(1_000_000 + HALF_AN_HOUR);
		await request.checkStatus();
		expect(request.status()).toBe("outcome-unknown");
		vi.setSystemTime(1_000_000 + HALF_AN_HOUR + 60_000);
		await request.checkStatus();
		expect(request.status()).toBe("error");
		await request.close();
	});
});
