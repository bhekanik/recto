import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { HistoryController } from "@/lib/history/use-document-history";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";

const mocks = vi.hoisted(() => ({
	reviewRun: vi.fn(),
	reviewReset: vi.fn(),
	toast: vi.fn(),
}));

vi.mock("@/lib/ai/use-ai-review", () => ({
	useAiReview: () => ({
		state: "idle" as const,
		summary: null,
		error: null,
		run: mocks.reviewRun,
		reset: mocks.reviewReset,
		reconcile: vi.fn(),
	}),
}));

vi.mock("@/lib/ai/use-ai-transform", () => ({
	useAiTransform: () => ({
		state: {
			status: "idle" as const,
			partial: "",
			error: null,
			awaitingDecision: false,
		},
		transform: vi.fn(),
		accept: vi.fn(),
		reject: vi.fn(),
		cancel: vi.fn(),
		reset: vi.fn(),
		reconcile: vi.fn(),
	}),
}));

vi.mock("@/lib/ai/use-rag", () => ({
	useRag: () => ({ reindexDocument: vi.fn() }),
}));

vi.mock("@/lib/ui/toast", () => ({ toast: mocks.toast }));

const { useAiFeatures } = await import("@/lib/studio/use-ai-features");

const NOT_SAVED =
	"The review did not start because your text is not saved yet. Check your connection, then try again.";
const DOC_1 = "doc1" as Id<"documents">;
const DOC_2 = "doc2" as Id<"documents">;

function makeController(opts: {
	typedText: string | null;
	flushQueuedMs?: number;
	staysQueued?: boolean;
	isRefused?: boolean;
}) {
	let typed = opts.typedText;
	let queued = false;
	const flush = vi.fn(() => {
		if (typed !== null) {
			typed = null;
			queued = true;
			if (!opts.staysQueued) {
				window.setTimeout(() => {
					queued = false;
				}, opts.flushQueuedMs ?? 50);
			}
		}
	});
	const controller = {
		currentNodeId: "n1",
		flush,
		getHeadNodeId: () => (opts.isRefused ? null : "n1"),
		hasPendingDraft: () => false,
		getHeldText: () => null,
		hasQueuedWrites: () => queued,
	} as unknown as HistoryController;
	const save = () => {
		queued = false;
	};
	return { controller, flush, save };
}

let root!: Root;
let latest!: ReturnType<typeof useAiFeatures>;

function mountFeatures(initial: {
	activeDocId: Id<"documents"> | null;
	effectiveAiEnabled: boolean;
	getController: () => HistoryController | null;
}) {
	const registry = new DocumentModelRegistry();
	function Harness(props: typeof initial) {
		latest = useAiFeatures({
			activeDocId: props.activeDocId,
			workspace: null,
			registry,
			activeMode: "raw",
			effectiveAiEnabled: props.effectiveAiEnabled,
			aiTransformMode: "pending",
			getActiveMarkdown: () => "Draft text.",
			getController: props.getController,
			setPaneDocument: () => {},
		});
		return null;
	}
	const render = (props: typeof initial) => {
		act(() => {
			root.render(createElement(Harness, props));
		});
	};
	render(initial);
	return { render };
}

beforeEach(() => {
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
	vi.useFakeTimers();
	mocks.reviewRun.mockReset().mockResolvedValue(undefined);
	mocks.reviewReset.mockReset();
	mocks.toast.mockReset();
	const container = document.body.appendChild(document.createElement("div"));
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	document.body.replaceChildren();
	vi.useRealTimers();
});

describe("a draft review waits for the text to be saved", () => {
	it("saves typed text first and reviews it when the server has it", async () => {
		const { controller, flush } = makeController({
			typedText: "The cat sat. The dog ran.",
			flushQueuedMs: 150,
		});
		mountFeatures({
			activeDocId: DOC_1,
			effectiveAiEnabled: true,
			getController: () => controller,
		});

		const pending = latest.aiReview.run();
		expect(flush).toHaveBeenCalledExactlyOnceWith({ typedOnly: true });
		expect(mocks.reviewRun).not.toHaveBeenCalled();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(100);
		});
		expect(mocks.reviewRun).not.toHaveBeenCalled();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(100);
		});
		await pending;
		expect(mocks.reviewRun).toHaveBeenCalledTimes(1);
	});

	it("stops when Assist goes off or the document becomes shared during the wait", async () => {
		const { controller } = makeController({
			typedText: "Private text.",
			flushQueuedMs: 150,
		});
		const h = mountFeatures({
			activeDocId: DOC_1,
			effectiveAiEnabled: true,
			getController: () => controller,
		});

		const pending = latest.aiReview.run();
		h.render({
			activeDocId: DOC_1,
			effectiveAiEnabled: false,
			getController: () => controller,
		});
		expect(mocks.reviewReset).toHaveBeenCalledTimes(1);

		await act(async () => {
			await vi.advanceTimersByTimeAsync(250);
		});
		await pending;

		expect(mocks.reviewRun).not.toHaveBeenCalled();
		expect(mocks.toast).not.toHaveBeenCalled();
	});

	it("stops and tells the writer when the text is still not saved", async () => {
		const { controller, save } = makeController({
			typedText: "Unsaved typed text.",
			staysQueued: true,
		});
		mountFeatures({
			activeDocId: DOC_1,
			effectiveAiEnabled: true,
			getController: () => controller,
		});

		const pending = latest.aiReview.run();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(5_100);
		});
		await pending;

		expect(mocks.reviewRun).not.toHaveBeenCalled();
		expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(NOT_SAVED, "error");

		const again = latest.aiReview.run();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1_000);
		});
		expect(mocks.reviewRun).not.toHaveBeenCalled();
		save();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(100);
		});
		await again;
		expect(mocks.reviewRun).toHaveBeenCalledTimes(1);
		expect(mocks.toast).toHaveBeenCalledTimes(1);
	});

	it("does nothing while Assist is off", async () => {
		const { controller, flush } = makeController({ typedText: "Private." });
		mountFeatures({
			activeDocId: DOC_1,
			effectiveAiEnabled: false,
			getController: () => controller,
		});

		await latest.aiReview.run();

		expect(flush).not.toHaveBeenCalled();
		expect(mocks.reviewRun).not.toHaveBeenCalled();
	});

	it.each([
		["the text is saved", false],
		["the wait ends", true],
	])("stops without a word when the page closes before %s", async (_, staysQueued) => {
		const { controller } = makeController({ typedText: "Typed.", staysQueued });
		mountFeatures({
			activeDocId: DOC_1,
			effectiveAiEnabled: true,
			getController: () => controller,
		});

		const pending = latest.aiReview.run();
		act(() => root.unmount());
		await vi.advanceTimersByTimeAsync(5_100);
		await pending;

		expect(mocks.reviewRun).not.toHaveBeenCalled();
		expect(mocks.toast).not.toHaveBeenCalled();
	});

	it("tells the writer when the server refused the save", async () => {
		const { controller } = makeController({
			typedText: "Typed.",
			isRefused: true,
		});
		mountFeatures({
			activeDocId: DOC_1,
			effectiveAiEnabled: true,
			getController: () => controller,
		});

		const pending = latest.aiReview.run();
		await vi.advanceTimersByTimeAsync(200);
		await pending;

		expect(mocks.reviewRun).not.toHaveBeenCalled();
		expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(NOT_SAVED, "error");
	});

	it("reviews a second document while the first one waits", async () => {
		const doc1 = makeController({
			typedText: "Doc 1 typed.",
			staysQueued: true,
		});
		const doc2 = makeController({
			typedText: null,
		});
		let active: Id<"documents"> = DOC_1;
		const getController = () =>
			active === DOC_1 ? doc1.controller : doc2.controller;

		const h = mountFeatures({
			activeDocId: DOC_1,
			effectiveAiEnabled: true,
			getController,
		});

		const doc1Pending = latest.aiReview.run();
		active = DOC_2;
		h.render({
			activeDocId: DOC_2,
			effectiveAiEnabled: true,
			getController,
		});

		await latest.aiReview.run();
		expect(mocks.reviewRun).toHaveBeenCalledTimes(1);

		await act(async () => {
			await vi.advanceTimersByTimeAsync(200);
		});
		await doc1Pending;
		expect(mocks.reviewRun).toHaveBeenCalledTimes(1);
		expect(mocks.toast).not.toHaveBeenCalled();
	});
});
