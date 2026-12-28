import {
	act,
	createElement,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { Mode } from "@/lib/modes/types";
import type { OverflowNotes } from "@/lib/overflow/use-overflow-notes";
import { DocumentModelRegistry } from "@/lib/workspace/document-registry";
import type { WorkspaceState } from "@/lib/workspace/types";
import { type StudioToolsApi, StudioToolsBridge } from "./studio-tools-bridge";

const mocks = vi.hoisted(() => ({
	reviewCalls: 0,
	toast: vi.fn(),
}));

const stableAction = vi.fn(async () => {
	mocks.reviewCalls += 1;
	return {
		commentsPlaced: 1,
		commentsTotal: 1,
		commentsDropped: 0,
		editsPlaced: 0,
		editsTotal: 0,
		editsDropped: 0,
		branchId: null,
	};
});
const stableMutation = vi.fn(async () => ({ acknowledged: true }));
const stableConvex = { query: vi.fn(async () => null) };

vi.mock("convex/react", () => ({
	useAction: () => stableAction,
	useMutation: () => stableMutation,
	useConvex: () => stableConvex,
}));

vi.mock("@clerk/nextjs", () => ({
	useAuth: () => ({ getToken: async () => "token", userId: "u1" }),
}));

vi.mock("@/lib/ui/toast", () => ({ toast: mocks.toast }));

let root: Root;

beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	mocks.reviewCalls = 0;
	mocks.toast.mockClear();
	stableAction.mockClear();
	stableMutation.mockClear();
	stableConvex.query.mockClear();
	root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
	act(() => root.unmount());
	document.body.replaceChildren();
});

function makeHarnessEnv(initialMd = "Hello world today.\n") {
	const registry = new DocumentModelRegistry();
	const docId = "doc1" as Id<"documents">;
	let md = initialMd;
	let head = "n1";
	const nodes: Array<{
		nodeId: string;
		parentId: string | null;
		writing: string;
	}> = [
		{
			nodeId: "n1",
			parentId: null,
			writing: JSON.stringify({ version: 1, alternatives: [], ghosts: [] }),
		},
	];
	registry.acquire(docId);
	registry.registerPane(docId, {
		paneId: "p1",
		mode: "raw",
		richRef: { current: null },
		cmRef: {
			current: {
				getCanonicalMarkdown: () => md,
				exportCaret: () => ({ offset: 0, anchor: 0, head: 5 }),
				getMarkdownSelection: () => ({ from: 0, to: 5 }),
				seed: (next: string) => {
					md = next;
				},
				importCaret: () => {},
				focus: () => {},
				isFocused: () => true,
				getRootElement: () => null,
				runFormat: () => {},
			} as never,
		},
	});
	const controller = {
		get currentNodeId() {
			return head;
		},
		getHeadNodeId: () => head,
		nodes,
		flush: () => {},
		hasQueuedWrites: () => false,
		hasPendingDraft: () => false,
		getHeldText: () => null,
		getRecordedText: () => md,
		commitWriting: (w: string, m: string) => {
			md = m;
			const id = `n${nodes.length + 1}`;
			nodes.push({ nodeId: id, parentId: head, writing: w });
			head = id;
			return id;
		},
		materializeAt: () => md,
	};
	const overflowNotes = {
		text: "",
		status: "saved",
		error: null,
		conflict: null,
		edit: () => {},
		flush: async () => true,
		replace: async () => true,
		resolve: async () => {},
	} as unknown as OverflowNotes;
	const workspace = {
		activePaneId: "p1",
		paneTree: {
			type: "pane",
			paneId: "p1",
			documentId: docId,
			mode: "raw",
			viewState: { selection: null, scrollTop: 0 },
		},
	} as unknown as WorkspaceState;
	return {
		registry,
		docId,
		getMd: () => md,
		controller,
		overflowNotes,
		workspace,
	};
}

describe("StudioToolsBridge", () => {
	it("publishes updates after alternatives addSuggested and remove, and refreshes lab closures across effectiveAiEnabled and activeMode", async () => {
		const env = makeHarnessEnv();
		const apiRef = { current: null as StudioToolsApi | null };
		const published: StudioToolsApi[] = [];
		const getController = () => env.controller as never;
		const makeProps = (enabled: boolean, mode: Mode) => ({
			activeDocId: env.docId,
			workspace: env.workspace,
			registry: env.registry,
			activeMode: mode,
			effectiveAiEnabled: enabled,
			activeDocIsOwned: true,
			aiTransformMode: "replace" as const,
			projectionGeneration: "g1",
			getActiveMarkdown: env.getMd,
			getController,
			setPaneDocument: () => {},
			overflowNotes: env.overflowNotes,
			isMobile: false,
			apiRef,
			onStateChange: (api: StudioToolsApi) => {
				published.push(api);
			},
		});

		await act(async () => {
			root.render(
				createElement(StudioToolsBridge, makeProps(false, "preview")),
			);
		});
		const offLab = published.at(-1)?.lab;
		expect(offLab).toBeTruthy();

		await act(async () => {
			root.render(createElement(StudioToolsBridge, makeProps(true, "preview")));
		});
		const onPreviewLab = published.at(-1)?.lab;
		expect(onPreviewLab?.rewriteIssue).not.toBe(offLab?.rewriteIssue);

		await act(async () => {
			root.render(createElement(StudioToolsBridge, makeProps(true, "raw")));
		});
		const onRawLab = published.at(-1)?.lab;
		expect(onRawLab?.rewriteIssue).not.toBe(onPreviewLab?.rewriteIssue);

		await act(async () => {
			apiRef.current?.alternatives.open();
		});
		const beforeAdd = published.length;

		await act(async () => {
			apiRef.current?.alternatives.addSuggested(
				["Greetings"],
				"word",
				{ from: 0, to: 5 },
				env.getMd(),
			);
		});
		const afterAdd = published.length;
		expect(afterAdd).toBeGreaterThan(beforeAdd);

		const group = apiRef.current?.alternatives.writing().alternatives[0];
		const candidate = group?.candidates[1];
		expect(group && candidate).toBeTruthy();
		if (group && candidate) {
			await act(async () => {
				await apiRef.current?.alternatives.remove(candidate.id, group.id);
			});
		}
		expect(published.length).toBeGreaterThan(afterAdd);
	});

	it("waits for aiReview readiness before draining a queued reviewDraft and clears queued actions on document switch or load error", async () => {
		const env = makeHarnessEnv("Hello world.\n");
		const getController = () => env.controller as never;
		let triggerReview = () => {};
		let triggerFailLoad = () => {};
		let switchDoc = (_id: Id<"documents">) => {};
		let failCalled = false;

		function Host() {
			const [docId, setDocId] = useState<Id<"documents">>(env.docId);
			const [mounted, setMounted] = useState(false);
			const [toolsApi, setToolsApi] = useState<StudioToolsApi | null>(null);
			const apiRef = useRef<StudioToolsApi | null>(null);
			const docIdRef = useRef(docId);
			docIdRef.current = docId;
			const prevDocRef = useRef(docId);
			const queueRef = useRef<
				Array<{
					documentId: Id<"documents">;
					needsReviewReady?: boolean;
					run: (api: StudioToolsApi) => void;
				}>
			>([]);

			const loadFail = useCallback(async () => {
				return Promise.reject(new Error("offline")).catch(() => {
					queueRef.current = [];
					mocks.toast("Assist tools did not load.", "error");
					return null;
				});
			}, []);

			useEffect(() => {
				if (prevDocRef.current !== docId) {
					prevDocRef.current = docId;
					queueRef.current = [];
				}
			}, [docId]);

			useEffect(() => {
				if (!toolsApi || queueRef.current.length === 0) return;
				const remaining: typeof queueRef.current = [];
				const toRun: Array<(api: StudioToolsApi) => void> = [];
				for (const item of queueRef.current) {
					if (item.documentId !== docId) continue;
					if (item.needsReviewReady && !toolsApi.ai.aiReview.ready) {
						remaining.push(item);
						continue;
					}
					toRun.push(item.run);
				}
				queueRef.current = remaining;
				for (const fn of toRun) fn(toolsApi);
			}, [toolsApi, docId]);

			triggerReview = () => {
				queueRef.current.push({
					documentId: docIdRef.current,
					needsReviewReady: true,
					run: (api) => {
						api.lab.dismissReview();
						api.ai.setAssistView("review");
						if (api.ai.aiReview.state !== "loading") {
							void api.ai.aiReview.run();
						}
					},
				});
				setMounted(true);
			};

			triggerFailLoad = () => {
				queueRef.current.push({
					documentId: docIdRef.current,
					run: () => {
						failCalled = true;
					},
				});
				void loadFail();
			};

			switchDoc = (next: Id<"documents">) => setDocId(next);

			return mounted
				? createElement(StudioToolsBridge, {
						activeDocId: docId,
						workspace: env.workspace,
						registry: env.registry,
						activeMode: "rich",
						effectiveAiEnabled: true,
						activeDocIsOwned: true,
						aiTransformMode: "replace",
						projectionGeneration: "g1",
						getActiveMarkdown: env.getMd,
						getController,
						setPaneDocument: () => {},
						overflowNotes: env.overflowNotes,
						isMobile: false,
						apiRef,
						onStateChange: setToolsApi,
					})
				: null;
		}

		await act(async () => {
			root.render(createElement(Host));
		});
		await act(async () => {
			triggerFailLoad();
			await Promise.resolve();
		});
		expect(mocks.toast).toHaveBeenCalledWith(
			"Assist tools did not load.",
			"error",
		);
		expect(failCalled).toBe(false);

		await act(async () => {
			triggerReview();
		});
		await act(async () => {
			await new Promise((r) => setTimeout(r, 30));
		});
		expect(mocks.reviewCalls).toBe(1);

		await act(async () => {
			switchDoc("doc2" as Id<"documents">);
		});
		expect(mocks.reviewCalls).toBe(1);
	});
});
