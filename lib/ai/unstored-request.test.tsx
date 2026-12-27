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
type Server = {
	review: () => Promise<void>;
	run: {
		status: string;
		errorCode?: string;
		output?: string;
		applicable?: boolean;
	} | null;
	called: string[];
};
const server = vi.hoisted((): Server => {
	vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://recto.test");
	return {
		review: async () => {},
		run: null,
		called: [],
	};
});

vi.mock("@clerk/nextjs", () => {
	const auth = { getToken: async () => "token" };
	return { useAuth: () => auth };
});
vi.mock("convex/react", () => {
	const convex = {
		query: async (query: Parameters<typeof getFunctionName>[0]) =>
			getFunctionName(query) === "ai/runs:get" ? server.run : null,
	};
	const mutate = async (name: string) => {
		server.called.push(name);
		if (name === "ai/runs:cancel") {
			return { cancelled: false, reason: "not_found" };
		}
		const { run } = server;
		server.run = null;
		return { acknowledged: run !== null && run.status !== "failed", ...run };
	};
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
	flush: () => {},
	getHeldText: () => null,
	getRecordedText: () => DRAFT,
	hasPendingWrites: false,
	hasQueuedWrites: () => false,
} as Partial<HistoryController> as HistoryController;
const commitProgrammatic = vi.fn(() => "rewritten");
Object.assign(controller, { commitProgrammatic });

type Request = {
	status: string;
	error?: string | null;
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

function useTransformRequest(to = 7): Request {
	const { state, transform, reconcile } = useAiTransform({
		documentId: DOC_ID,
		getController: () => controller,
		getDocMarkdown: () => DRAFT,
		mode: "pending",
	});
	return {
		status: state.status,
		error: state.error,
		send: async () =>
			await transform({
				instruction: "Tighten",
				instructionLabel: "Tighten",
				snapshot: {
					sourceNodeId: "head",
					sourceMarkdown: DRAFT,
					range: { from: 0, to },
					selection: DRAFT.slice(0, to),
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
		error: () => request().error,
		send: async () => await act(async () => await request().send()),
		checkStatus: async () =>
			await act(async () => await request().checkStatus()),
		close: async () => await act(async () => root.unmount()),
	};
}

describe.each([
	{ name: "review", useRequest: useReviewRequest },
	{ name: "transform", useRequest: () => useTransformRequest() },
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

describe("a rewrite that cannot go into the draft", () => {
	beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
	afterEach(() => {
		server.run = null;
		commitProgrammatic.mockClear();
		vi.unstubAllGlobals();
	});

	it.each([
		["ai_text_too_long", "breaks off", "Select a shorter passage"],
		["ai_text_too_long", "ends", "Select a shorter passage"],
		["ai_credential_refused", "breaks off", "Replace it"],
		["provider_interrupted", "breaks off", "stopped before it finished"],
		["provider_interrupted", "ends", "stopped before it finished"],
	])("says why and can be sent again after the server refused it with %s and the stream %s", async (errorCode, how, message) => {
		server.run = { status: "failed", errorCode };
		vi.stubGlobal("fetch", async () => {
			const chunks = [new TextEncoder().encode("Half a sent")];
			return new Response(
				new ReadableStream({
					pull(controller) {
						const chunk = chunks.shift();
						if (chunk) controller.enqueue(chunk);
						else if (how === "ends") controller.close();
						else controller.error(new TypeError("Connection closed"));
					},
				}),
			);
		});
		const request = await open(() => useTransformRequest());
		await request.send();
		expect(request.status()).toBe("error");
		expect(request.error()).toContain(message);

		vi.stubGlobal("fetch", async () => Response.json({}, { status: 500 }));
		const sentAgain = vi.spyOn(globalThis, "fetch");
		await request.send();
		expect(sentAgain).toHaveBeenCalledOnce();
		await request.close();
	});

	const WITH_IMAGE = "A ![](https://c.example/x) draft";

	it.each([
		["that would hide the rest of the draft", "<script>"],
		["with no words", " \n"],
		["that adds an image", WITH_IMAGE],
	])("leaves the way free for the next one after a reply %s", async (_, reply) => {
		const replies = [reply, "A better draft"];
		vi.stubGlobal("fetch", async () => {
			if (server.run) {
				const code = "request_in_progress";
				return Response.json({ code }, { status: 409 });
			}
			server.run = { status: "succeeded" };
			return new Response(replies.shift());
		});
		const request = await open(() => useTransformRequest());
		await request.send();
		expect(request.status()).toBe("error");
		await request.send();
		expect(request.status()).toBe("committed");
		await request.close();
	});

	it.each([
		"<script>",
		" \n",
	])("asks to check the status when the server does not settle the reply %j", async (reply) => {
		vi.stubGlobal("fetch", async () => new Response(reply));
		const request = await open(() => useTransformRequest());
		await request.send();
		expect(request.status()).toBe("outcome-unknown");
		await request.close();
	});

	it("is settled on the server when it adds an image, so that it can be sent again", async () => {
		server.run = { status: "succeeded" };
		vi.stubGlobal("fetch", async () => new Response(WITH_IMAGE));
		const request = await open(() => useTransformRequest());
		server.called.length = 0;
		await request.send();
		expect(request.status()).toBe("error");
		expect(request.error()).toContain("added or changed a link, an image");
		expect(server.called).toEqual(["ai/runs:acknowledge"]);
		expect(commitProgrammatic).not.toHaveBeenCalled();
		await request.close();
	});

	it("is refused after a lost reply too when it adds an image", async () => {
		vi.stubGlobal("fetch", async () => {
			throw new TypeError("Connection lost");
		});
		const request = await open(() => useTransformRequest());
		await request.send();
		expect(request.status()).toBe("outcome-unknown");
		server.run = {
			status: "succeeded",
			applicable: true,
			output: WITH_IMAGE,
		};
		await request.checkStatus();
		expect(request.status()).toBe("error");
		expect(request.error()).toContain("added or changed a link, an image");
		expect(commitProgrammatic).not.toHaveBeenCalled();
		await request.close();
	});

	it("does not stay on Rewriting when putting it in the draft throws", async () => {
		server.run = { status: "succeeded" };
		vi.stubGlobal("fetch", async () => new Response("A better draft."));
		const request = await open(() => useTransformRequest(DRAFT.length + 1));
		await request.send().catch(() => {});
		expect(request.status()).toBe("error");
		await request.close();
	});
});
