import {
	act,
	createElement,
	forwardRef,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorHandle } from "@/lib/editor/handle";
import { normalizeMarkdown } from "@/lib/markdown";
import type { CaretPosition, Mode } from "@/lib/modes/types";
import type { PaneLeaf, PaneViewState } from "@/lib/workspace/types";

const DOC = "d" as Id<"documents">;
const NEXT_DOC = "e" as Id<"documents">;

class FakeEditor {
	text = "";
	seeds: string[] = [];
	isEdited = false;
	carets: number[] = [];
	focused = 0;
	readonly scroller = document.createElement("div");
	readonly surface = this.scroller.appendChild(document.createElement("div"));
	onChange: () => void = () => {};

	constructor(private readonly show: (markdown: string) => string) {}

	type(text: string) {
		this.text = text;
		this.isEdited = true;
		this.onChange();
	}

	handle() {
		return {
			seed: (markdown: string) => {
				this.seeds.push(markdown);
				this.text = this.show(markdown);
				this.isEdited = false;
			},
			isEdited: () => this.isEdited,
			getCanonicalMarkdown: () => this.text,
			getPmView: () => (studio.isViewLive ? {} : null),
			getParser: () => null,
			getCmView: () => null,
			getRootElement: () => this.surface,
			isFocused: () => false,
			focus: () => {
				this.focused += 1;
			},
			exportCaret: () => ({ offset: 7, anchor: 7, head: 7 }),
			importCaret: ({ head }: CaretPosition) => {
				if (studio.isViewLive) this.carets.push(head);
			},
			setMeta: () => {},
			setCommentHighlights: () => {},
			setWritingMarks: () => {},
			setLabMarks: () => {},
		};
	}
}

const studio = vi.hoisted(() => ({
	rich: [] as unknown[],
	raw: [] as unknown[],
	typed: "",
	head: "",
	held: "",
	store: "",
	activePaneId: "1",
	generation: 0,
	isViewLive: true,
	viewState: { selection: null, scrollTop: 0 } as PaneViewState,
	setMode: (_paneId: string, _mode: string) => {},
	sync: {} as Record<string, unknown>,
	previewed: [] as string[],
	toasts: [] as string[],
}));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ getToken: vi.fn() }) }));
vi.mock("convex/react", () => ({
	useConvex: () => null,
	useQuery_experimental: () => ({ status: "success", data: [] }),
}));
vi.mock("@/lib/proofing/use-writing-check", () => ({
	useWritingCheck: () => ({ needsBrowserSpelling: false }),
}));
vi.mock("@/lib/ui/toast", () => ({
	toast: (message: string) => studio.toasts.push(message),
}));
vi.mock("@/lib/studio/settings-context", () => ({
	useStudioSettingsContext: () => ({}),
}));
vi.mock("@/lib/editor/preview", () => ({
	PreviewPane: ({ markdown }: { markdown: string }) => {
		studio.previewed.push(markdown);
		return null;
	},
}));

function fakeEditorComponent(
	editors: unknown[],
	show: (markdown: string) => string,
) {
	return forwardRef(function Fake({ onChange }: { onChange: () => void }, ref) {
		const [editor] = useState(() => new FakeEditor(show));
		const host = useRef<HTMLDivElement>(null);
		editor.onChange = onChange;
		useEffect(() => {
			editors.push(editor);
			host.current?.append(editor.scroller);
		}, [editor]);
		useImperativeHandle(ref, () => editor.handle());
		return createElement("div", { ref: host });
	});
}
vi.mock("@/lib/editor/codemirror/editor", () => ({
	CodeMirrorEditor: fakeEditorComponent(studio.raw, normalizeMarkdown),
}));
vi.mock("@/lib/editor/milkdown", () => ({
	MilkdownEditor: fakeEditorComponent(studio.rich, (markdown) => markdown),
}));
vi.mock("@/lib/workspace/workspace-context", async () => {
	const { DocumentModelRegistry } = await import(
		"@/lib/workspace/document-registry"
	);
	const registry = new DocumentModelRegistry();
	const actions = {
		setPaneViewState: (_: string, viewState: PaneViewState) => {
			studio.viewState = viewState;
		},
		setPaneMode: (paneId: string, mode: string) => studio.setMode(paneId, mode),
	};
	const history = {
		nodes: [],
		getHeadNodeId: () => "head",
		materializeAt: () => studio.head,
		getRecordedText: () => studio.head,
		getHeldText: () => studio.held || null,
	};
	const getDocumentHistory = () => history;
	return {
		useWorkspace: () => ({
			workspace: { activePaneId: studio.activePaneId },
			actions,
			registry,
			getDocumentHistory,
		}),
		useBridgeSession: () => null,
		useDocumentSyncFor: () => studio.sync,
	};
});

const { PaneEditor } = await import("./pane-editor");
await (await import("@/lib/editor/load")).loadEditors();
const { FOCUS_EDITOR_EVENT, SWITCH_MODE_EVENT } = await import("@/lib/events");

let root: Root;
let modes: Mode[];
let shownDocument: Id<"documents">;

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(() => {
	shownDocument = DOC;
	studio.rich.length = 0;
	studio.raw.length = 0;
	studio.previewed.length = 0;
	studio.toasts.length = 0;
	studio.activePaneId = "1";
	studio.held = "";
	studio.isViewLive = true;
	studio.viewState = { selection: null, scrollTop: 0 };
	studio.setMode = (paneId, mode) => {
		modes[Number(paneId) - 1] = mode as Mode;
	};
	root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
	await act(async () => root.unmount());
	document.body.replaceChildren();
});

function publish(markdown: string) {
	studio.generation += 1;
	studio.sync = {
		markdown,
		projectionGeneration: `g${studio.generation}`,
		handleEditorChange: (change?: {
			handle?: Pick<EditorHandle, "getCanonicalMarkdown"> | null;
		}) => {
			studio.typed = change?.handle?.getCanonicalMarkdown() ?? "";
		},
		flushHistory: commit,
		flushMarkdown: async () => {
			studio.store = studio.typed;
		},
	};
}

function commit() {
	if (studio.typed === studio.head) return;
	studio.head = studio.typed;
	publish(studio.head);
}

function changeElsewhere(markdown: string) {
	studio.typed = markdown;
	studio.head = markdown;
	publish(markdown);
}

function makeScrollable({ scroller }: FakeEditor) {
	scroller.style.overflowY = "auto";
	Object.defineProperty(scroller, "scrollHeight", { value: 1000 });
}

async function render() {
	await act(async () => {
		root.render(
			modes.map((mode, index) => {
				const paneId = String(index + 1);
				const leaf: PaneLeaf = {
					type: "pane",
					paneId,
					documentId: shownDocument,
					mode,
					viewState: studio.viewState,
				};
				const noop = () => {};
				return createElement(PaneEditor, {
					key: paneId,
					leaf,
					isActive: paneId === studio.activePaneId,
					onFocus: noop,
					onOpenSwitcher: noop,
					onCreate: noop,
					onCompareDraft: noop,
					canClose: modes.length > 1,
					onClose: noop,
				});
			}),
		);
	});
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 80));
	});
}

async function open(saved: string, ...panes: Mode[]) {
	modes = panes;
	studio.store = saved;
	changeElsewhere(saved);
	await render();
	const rich = (index: number) => studio.rich[index] as FakeEditor;
	const raw = (index: number) => studio.raw[index] as FakeEditor;
	return { rich, raw };
}

async function activate(paneId: string) {
	studio.activePaneId = paneId;
	await render();
}

async function switchActivePaneTo(mode: Mode) {
	await act(async () => {
		window.dispatchEvent(
			new CustomEvent(SWITCH_MODE_EVENT, { detail: { mode } }),
		);
	});
	await render();
}

it("seeds a pane once, and an older commit never lands on its live text", async () => {
	const { rich } = await open("- one\n", "rich");
	rich(0).type("- one two\n");
	rich(0).type("- one two three\n");
	await activate("pane of another document");
	publish("- one two\n");
	await render();
	expect(rich(0).seeds).toEqual(["- one\n"]);
	expect(rich(0).text).toBe("- one two three\n");
});

it("shows a second pane only text that is as new as the pane typed in", async () => {
	const { rich } = await open("One.\n", "rich", "rich");
	rich(0).type("One two.\n");
	commit();
	rich(0).type("One two three.\n");
	await render();
	expect(rich(1).text).toBe("One.\n");

	commit();
	await render();
	expect(rich(1).text).toBe("One two three.\n");

	rich(0).handle().seed("From another device.\n");
	changeElsewhere("From another device.\n");
	await render();
	expect(rich(1).text).toBe("From another device.\n");
	expect(rich(0).seeds).toEqual(["One.\n", "From another device.\n"]);
});

it("hands the newest words to the pane the writer moves to", async () => {
	const { rich } = await open("One.\n", "rich", "rich");
	rich(0).type("One two.\n");
	await activate("2");
	expect(rich(1).text).toBe("One two.\n");

	rich(1).type("One two three.\n");
	await activate("1");
	expect(rich(0).text).toBe("One two three.\n");
});

it("commits nothing when the writer opens or picks a pane showing another device's text", async () => {
	const { rich } = await open("One.\n", "rich");
	const flushes: (boolean | undefined)[] = [];
	studio.held = "One, from another device.\n";
	publish(studio.held);
	studio.sync.flushHistory = (opts?: { typedOnly?: boolean }) =>
		flushes.push(opts?.typedOnly);
	modes = ["rich", "rich"];
	await activate("2");
	expect(rich(1).text).toBe(studio.held);
	await activate("1");
	expect(rich(0).text).toBe(studio.held);
	expect(new Set(flushes)).toEqual(new Set([true]));
});

it("records the text of the pane typed in, not of the active one", async () => {
	const { rich } = await open("One.\n", "rich", "rich");
	rich(1).type("Typed in the second pane.\n");
	expect(studio.typed).toBe("Typed in the second pane.\n");
});

it("opens a second pane with words that are not saved yet", async () => {
	const { rich } = await open("One.\n", "rich");
	rich(0).type("One two.\n");
	modes = ["rich", "rich"];
	await activate("2");
	expect(rich(1).text).toBe("One two.\n");
});

it("keeps a style the writer chose in Raw when the pane goes to Rich", async () => {
	const { rich, raw } = await open("* one\n", "raw");
	expect(raw(0).text).toBe("- one\n");
	raw(0).type("- one!\n");
	raw(0).type("- one\n");
	await switchActivePaneTo("rich");
	expect(rich(0).text).toBe("- one\n");
	expect(studio.store).toBe("- one\n");
});

it("changes nothing when Raw was only looked at", async () => {
	const { rich } = await open("* one\n", "raw");
	await switchActivePaneTo("rich");
	expect(rich(0).text).toBe("* one\n");
	expect(studio.store).toBe("* one\n");
});

it("does not render the hidden preview while the writer types", async () => {
	const { rich } = await open("One.\n", "rich");
	rich(0).type("One two.\n");
	commit();
	await render();
	expect(studio.previewed).toEqual([]);

	await switchActivePaneTo("preview");
	expect(studio.previewed.at(-1)).toBe("One two.\n");
	const shown = studio.previewed.length;
	await switchActivePaneTo("rich");
	rich(0).type("One two three.\n");
	commit();
	await render();
	expect(studio.previewed.slice(shown)).not.toContain("One two three.\n");
});

it("does not take the focus back once the writer has left the pane", async () => {
	const frames: FrameRequestCallback[] = [];
	vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
		frames.push(frame),
	);
	const { rich } = await open("One.\n", "rich", "rich");
	const focused = rich(0).focused;
	await activate("2");
	for (const frame of frames.splice(0)) frame(0);
	vi.unstubAllGlobals();
	expect(focused).toBeGreaterThan(0);
	expect(rich(0).focused).toBe(focused);
});

it.each([
	"rich",
	"raw",
] as const)("does not take the focus back to %s when another pane gets it in the same frame", async (mode) => {
	const { rich, raw } = await open("One.\n", mode, "rich");
	const editor = mode === "rich" ? rich(0) : raw(0);
	const frames: FrameRequestCallback[] = [];
	vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
		frames.push(frame),
	);
	window.dispatchEvent(new Event(FOCUS_EDITOR_EVENT));
	const { focused } = editor;
	await activate("2");
	for (const frame of frames.splice(0)) frame(0);
	vi.unstubAllGlobals();
	expect(editor.focused).toBe(focused);
});

it("opens at the top when no place is saved", async () => {
	const { rich } = await open("One two.\n", "rich");
	expect(rich(0).carets).toEqual([0]);
});

it("goes back to the saved place once a slow editor shows the text", async () => {
	studio.isViewLive = false;
	studio.viewState = { selection: { anchor: 5, head: 5 }, scrollTop: 0.5 };
	const { rich } = await open("One two.\n", "rich");
	makeScrollable(rich(0));
	expect(rich(0).carets).toEqual([]);

	studio.isViewLive = true;
	await render();
	expect(rich(0).carets).toEqual([5]);
	expect(rich(0).scroller.scrollTop).toBe(500);
});

it("saves how far the page around the editor was scrolled", async () => {
	const { rich } = await open("One two.\n", "rich");
	makeScrollable(rich(0));
	rich(0).scroller.scrollTop = 250;
	rich(0).surface.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
	expect(studio.viewState).toEqual({
		selection: { anchor: 7, head: 7 },
		scrollTop: 0.25,
	});
});

it("saves the place when the page closes while the writer is in the editor", async () => {
	const { rich } = await open("One two.\n", "rich");
	makeScrollable(rich(0));
	rich(0).scroller.scrollTop = 250;
	window.dispatchEvent(new Event("pagehide"));
	expect(studio.viewState.scrollTop).toBe(0);

	rich(0).surface.focus();
	window.dispatchEvent(new Event("pagehide"));
	expect(studio.viewState).toEqual({
		selection: { anchor: 7, head: 7 },
		scrollTop: 0.25,
	});
});

it("says when a draft is no longer shared, and keeps its name and text", async () => {
	const share = { title: "Harbour", hasEnded: false };
	const { raw } = await open("Quiet.\n", "raw", "preview");
	studio.sync = { ...studio.sync, share };
	await render();
	const notice = () =>
		[...document.querySelectorAll('[role="status"]')].map(
			(status) => status.textContent,
		);
	expect(notice().join("")).toBe("");
	studio.sync = { ...studio.sync, share: { ...share, hasEnded: true } };
	await render();
	expect(notice().join("")).toContain("no longer shared with you");
	expect(document.body.textContent).toContain("Harbour");
	expect(raw(0).text).toBe("Quiet.\n");
});

async function showNextDocument(saved: string) {
	shownDocument = NEXT_DOC;
	changeElsewhere(saved);
	await render();
}

it("puts the cursor in a document opened in the active pane", async () => {
	const { rich } = await open("one\n", "rich");
	await showNextDocument("two\n");
	expect(rich(1).text).toBe("two\n");
	expect(rich(1).focused).toBeGreaterThan(0);
});

it("waits for a slow editor before it puts the cursor in it", async () => {
	const { rich } = await open("one\n", "rich");
	studio.isViewLive = false;
	await showNextDocument("two\n");
	expect(rich(1).focused).toBe(0);
	studio.isViewLive = true;
	await render();
	expect(rich(1).focused).toBeGreaterThan(0);
});

it("leaves the cursor in a field the writer moved to", async () => {
	const { rich } = await open("one\n", "rich");
	document.body.appendChild(document.createElement("textarea")).focus();
	await showNextDocument("two\n");
	expect(rich(1).focused).toBe(0);
});

it("waits for an open dialog to close before it takes the cursor", async () => {
	const { rich } = await open("one\n", "rich");
	const dialog = document.body.appendChild(document.createElement("div"));
	dialog.setAttribute("role", "dialog");
	dialog.appendChild(document.createElement("input")).focus();
	await showNextDocument("two\n");
	expect(rich(1).focused).toBe(0);
	dialog.remove();
	await render();
	expect(rich(1).focused).toBeGreaterThan(0);
});

it("leaves the cursor alone when another pane's document changes", async () => {
	const { rich } = await open("one\n", "rich");
	await activate("2");
	const before = rich(0).focused;
	await showNextDocument("two\n");
	expect(rich(0).focused).toBe(before);
	expect(rich(1).focused).toBe(0);
});
