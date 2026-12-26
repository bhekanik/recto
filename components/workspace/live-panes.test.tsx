import { TextSelection } from "@milkdown/prose/state";
import { type ComponentProps, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorChange, EditorHandle } from "@/lib/editor/handle";
import { GroupingController } from "@/lib/history/grouping";
import type { Mode } from "@/lib/modes/types";
import {
	DocumentModelRegistry,
	type PaneRegistration,
} from "@/lib/workspace/document-registry";

type Doc = { sync: object | null; history: object | null; saved: string };
type Pane = { paneId: string; documentId: string; mode: Mode };
type Image = { url: string; alt: string };

const studio = vi.hoisted(() => ({
	registry: null as DocumentModelRegistry | null,
	docs: new Map<string, unknown>(),
	activePaneId: "1",
	setMode: (_paneId: string, _mode: string) => {},
	finishUpload: (_image: Image) => {},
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
vi.mock("@/lib/studio/settings-context", () => ({
	useStudioSettingsContext: () => ({}),
}));
vi.mock("@/lib/ui/toast", () => ({
	toast: (message: string) => studio.toasts.push(message),
}));
vi.mock("@/lib/editor/image-upload", async (original) => ({
	...(await original<typeof import("@/lib/editor/image-upload")>()),
	uploadImage: () =>
		new Promise<Image>((resolve) => {
			studio.finishUpload = resolve;
		}),
}));
vi.mock("@/lib/workspace/workspace-context", async () => {
	const { BridgeSession } = await import("@/lib/bridge/coordinator");
	const actions = {
		setPaneViewState: () => {},
		setPaneMode: (paneId: string, mode: string) => studio.setMode(paneId, mode),
	};
	const docOf = (id: string | null) =>
		studio.docs.get(id ?? "") as Doc | undefined;
	const getDocumentHistory = (id: string) => docOf(id)?.history ?? null;
	return {
		useWorkspace: () => ({
			workspace: { activePaneId: studio.activePaneId },
			actions,
			registry: studio.registry,
			getDocumentHistory,
		}),
		useBridgeSession: (id: Id<"documents"> | null, markdown: string) => {
			if (!id || !studio.registry) return null;
			const known = studio.registry.getBridge(id);
			if (known) return known;
			const session = new BridgeSession(markdown);
			studio.registry.setBridge(id, session);
			return session;
		},
		useDocumentSyncFor: (id: string | null) => docOf(id)?.sync ?? null,
	};
});

const { PaneEditor } = await import("./pane-editor");
await (await import("@/lib/editor/load")).loadEditors();
const { EDITOR_CHANGE_EVENT, SWITCH_MODE_EVENT } = await import("@/lib/events");

let root: Root;
let panes: Pane[];
let registrations: Map<string, PaneRegistration>;

class WatchedRegistry extends DocumentModelRegistry {
	override registerPane(id: Id<"documents">, registration: PaneRegistration) {
		registrations.set(registration.paneId, registration);
		super.registerPane(id, registration);
	}
}

beforeEach(() => {
	registrations = new Map();
	studio.registry = new WatchedRegistry();
	studio.docs.clear();
	studio.activePaneId = "1";
	studio.toasts = [];
	studio.setMode = (paneId, mode) =>
		show(
			...panes.map((pane) =>
				pane.paneId === paneId ? { ...pane, mode: mode as Mode } : pane,
			),
		);
	root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
	root.unmount();
	document.body.replaceChildren();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function show(...next: Pane[]) {
	panes = next;
	root.render(
		panes.map(({ paneId, documentId, mode }) => {
			const props: ComponentProps<typeof PaneEditor> = {
				leaf: {
					type: "pane",
					paneId,
					documentId: documentId as Id<"documents">,
					mode,
					viewState: { selection: null, scrollTop: 0 },
				},
				isActive: paneId === studio.activePaneId,
				onFocus: () => {
					studio.activePaneId = paneId;
					show(...panes);
				},
				onOpenSwitcher: () => {},
				onCreate: () => {},
				onCompareDraft: () => {},
				canClose: panes.length > 1,
				onClose: () => {},
			};
			return createElement(PaneEditor, { key: paneId, ...props });
		}),
	);
}

function addDocument(id: string, saved: string): Doc {
	const texts = new Map([["root", saved]]);
	let head = "root";
	let generation = 0;
	const doc: Doc = { sync: null, history: null, saved };
	const grouping = new GroupingController({
		rootNodeId: "root",
		rootMarkdown: saved,
		onCommit: ({ nodeId, markdown }) => {
			texts.set(nodeId, markdown);
			head = nodeId;
			setTimeout(() => {
				publish(markdown);
				show(...panes);
			}, 0);
		},
	});
	const publish = (markdown: string) => {
		generation += 1;
		doc.sync = {
			markdown,
			projectionGeneration: `${id}:${generation}`,
			handleEditorChange: ({
				handle,
				structural,
			}: EditorChange & { handle: EditorHandle }) => {
				doc.saved = handle.getCanonicalMarkdown();
				grouping.record(doc.saved, null, { structural });
			},
			flushHistory: () => {
				studio.registry
					?.getPrimaryHandle(id as Id<"documents">, studio.activePaneId)
					?.reportLastEdit?.();
				grouping.flush();
			},
			flushMarkdown: async () => {},
		};
	};
	doc.history = {
		nodes: [],
		getHeadNodeId: () => head,
		materializeAt: (nodeId: string) => texts.get(nodeId) ?? null,
		getRecordedText: () => grouping.currentMarkdown,
		getHeldText: () => grouping.heldMarkdown,
	};
	publish(saved);
	studio.docs.set(id, doc);
	return doc;
}

const pane = (paneId: string, mode: Mode = "rich", documentId = "a"): Pane => ({
	paneId,
	documentId,
	mode,
});

async function open(...opened: Pane[]) {
	show(...opened);
	await wait(60);
	await vi.waitFor(() => {
		for (const { paneId } of opened)
			expect(
				registrations.get(paneId)?.richRef.current?.getPmView(),
			).toBeTruthy();
	});
	await wait(120);
}

function editorsOf(paneId: string) {
	const registration = registrations.get(paneId);
	const pmView = registration?.richRef.current?.getPmView();
	const cmView = registration?.cmRef.current?.getCmView();
	if (!registration || !pmView || !cmView) throw new Error("no editors");
	return { registration, pmView, cmView };
}

function textIn(paneId: string): string {
	const { registration } = editorsOf(paneId);
	const { mode, richRef, cmRef } = registration;
	const handle = mode === "rich" ? richRef.current : cmRef.current;
	return handle?.getCanonicalMarkdown() ?? "";
}

function type(paneId: string, after: string, text: string) {
	const { registration, pmView, cmView } = editorsOf(paneId);
	if (registration.mode !== "rich") {
		const at = cmView.state.doc.toString().indexOf(after) + after.length;
		cmView.dispatch({ changes: { from: at, insert: text } });
		return;
	}
	const at = pmView.state.doc.textContent.indexOf(after) + after.length + 1;
	pmView.dispatch(pmView.state.tr.insertText(text, at));
}

function click(paneId: string) {
	const { registration, pmView, cmView } = editorsOf(paneId);
	const surface = registration.mode === "rich" ? pmView.dom : cmView.contentDOM;
	surface.dispatchEvent(new Event("pointerdown", { bubbles: true }));
	surface.focus();
}

async function clickAndLook(paneId: string) {
	click(paneId);
	await wait(20);
}

function switchModeTo(mode: Mode) {
	window.dispatchEvent(
		new CustomEvent(SWITCH_MODE_EVENT, { detail: { mode } }),
	);
}

function pasteImage(paneId: string) {
	const { registration, pmView, cmView } = editorsOf(paneId);
	const file = new File(["png"], "photo.png", { type: "image/png" });
	const paste = Object.assign(
		new Event("paste", { bubbles: true, cancelable: true }),
		{
			clipboardData: {
				items: [{ kind: "file", type: file.type, getAsFile: () => file }],
				getData: () => "",
			},
		},
	);
	const surface = registration.mode === "rich" ? pmView.dom : cmView.contentDOM;
	surface.dispatchEvent(paste);
}

const PHOTO = { url: "https://cdn.example/photo.png", alt: "photo" };

describe("a document open in two panes", () => {
	it.each([
		["rich", 0],
		["rich", 100],
		["rich", 260],
		["raw", 0],
		["raw", 260],
	] as const)("shows the last words in a %s pane clicked after %i ms, and typing there keeps them", async (mode, delay) => {
		const doc = addDocument("a", "Start.\n");
		await open(pane("1"), pane("2", mode));
		click("1");
		type("1", "Start.", " early");
		await wait(delay);
		await clickAndLook("2");
		expect(textIn("2")).toBe("Start. early\n");

		type("2", "early", " SECOND");
		await wait(900);
		expect(doc.saved).toBe("Start. early SECOND\n");
		expect(textIn("1")).toBe("Start. early SECOND\n");
	});

	it.each([
		["is closed", () => show(pane("2"))],
		["shows another document", () => show(pane("1", "rich", "b"), pane("2"))],
		["goes to Preview", () => switchModeTo("preview")],
	])("shows the last words in the other pane when the first %s", async (_, leave) => {
		addDocument("b", "Other.\n");
		const doc = addDocument("a", "One.\n");
		await open(pane("1"), pane("2"));
		type("1", "One", " two");
		leave();
		await wait(900);
		expect(textIn("2")).toBe("One two.\n");

		await clickAndLook("2");
		type("2", "two", " three");
		await wait(300);
		expect(doc.saved).toBe("One two three.\n");
	});

	it("shows the last words in a pane that takes over at once", async () => {
		addDocument("a", "One.\n");
		await open(pane("1"), pane("2"));
		type("1", "One", " two");
		studio.activePaneId = "2";
		show(pane("2"));
		await wait(20);
		expect(textIn("2")).toBe("One two.\n");
	});

	it("shows the last words when a Preview goes to Rich at once", async () => {
		addDocument("a", "One.\n");
		await open(pane("1", "preview"), pane("2"));
		await clickAndLook("2");
		type("2", "One", " two");
		studio.activePaneId = "1";
		show(...panes);
		await wait(20);
		switchModeTo("rich");
		await wait(300);
		expect(textIn("1")).toBe("One two.\n");
	});

	it("catches up when the writer goes back to the text that was recorded", async () => {
		addDocument("a", "One.\n");
		await open(pane("1"), pane("2"));
		type("1", "One", "A");
		await wait(690);
		type("1", "OneA", "B");
		await wait(100);
		expect([textIn("1"), textIn("2")]).toEqual(["OneAB.\n", "One.\n"]);

		const { pmView } = editorsOf("1");
		pmView.dispatch(pmView.state.tr.delete(5, 6));
		await wait(500);
		expect([textIn("1"), textIn("2")]).toEqual(["OneA.\n", "OneA.\n"]);
	});

	it("catches up when the focus leaves it", async () => {
		addDocument("a", "One.\n");
		await open(pane("1"), pane("2"));
		const { pmView } = editorsOf("2");
		pmView.dom.focus();
		type("1", "One", "A");
		await wait(900);
		expect(textIn("2")).toBe("One.\n");
		pmView.dom.blur();
		await wait(300);
		expect(textIn("2")).toBe("OneA.\n");
	});

	it("catches up while another document is being edited", async () => {
		addDocument("a", "One.\n");
		await open(pane("1"), pane("2"));
		type("1", "One", "A");
		await wait(690);
		type("1", "OneA", "B");
		await wait(100);
		const { pmView } = editorsOf("1");
		pmView.dispatch(pmView.state.tr.delete(5, 6));
		for (let i = 0; i < 12; i++) {
			window.dispatchEvent(
				new CustomEvent(EDITOR_CHANGE_EVENT, { detail: { documentId: "b" } }),
			);
			await wait(50);
		}
		expect(textIn("2")).toBe("OneA.\n");
	});

	it("keeps the caret of the pane that follows", async () => {
		addDocument("a", "First words.\n\nSecond paragraph.\n");
		await open(pane("1", "raw"), pane("2", "raw"));
		const { cmView } = editorsOf("2");
		cmView.dispatch({ selection: { anchor: 20 } });
		type("1", "words.", "!");
		await wait(900);
		expect(textIn("2")).toBe("First words.!\n\nSecond paragraph.\n");
		expect(cmView.state.selection.main.head).toBe(20);
	});
});

describe("an image that finishes uploading", () => {
	it.each([
		["rich", "raw"],
		["raw", "rich"],
	] as const)("never replaces words typed after a switch from %s to %s", async (from, to) => {
		const doc = addDocument("a", "Hello.\n");
		await open(pane("1", from));
		pasteImage("1");
		switchModeTo(to);
		await wait(50);
		type("1", "Hello", " typed");
		studio.finishUpload(PHOTO);
		await wait(400);
		expect(textIn("1")).toBe("Hello typed.\n");
		expect(doc.saved).toBe("Hello typed.\n");
		expect(studio.toasts).toHaveLength(1);
	});

	it("never replaces words typed in another pane of the document", async () => {
		const doc = addDocument("a", "Hello.\n");
		await open(pane("1"), pane("2"));
		pasteImage("1");
		await clickAndLook("2");
		type("2", "Hello", " typed");
		await wait(300);
		studio.finishUpload(PHOTO);
		await wait(900);
		expect(doc.saved).toBe("Hello typed.\n");
		expect(textIn("2")).toBe("Hello typed.\n");
	});

	it("lands in its pane while the writer is in another document", async () => {
		addDocument("b", "Other.\n");
		const doc = addDocument("a", "Hello.\n");
		await open(pane("1"), pane("2", "rich", "b"));
		pasteImage("1");
		await clickAndLook("2");
		studio.finishUpload(PHOTO);
		await wait(50);
		expect(doc.saved).toContain(`![photo](${PHOTO.url})`);
		expect(studio.toasts).toEqual([]);
	});

	it.each([
		"1",
		"2",
	])("lands in pane %s of two while the writer is in another document", async (paneId) => {
		addDocument("b", "Other.\n");
		const doc = addDocument("a", "Hello.\n");
		await open(pane("1"), pane("2"), pane("3", "rich", "b"));
		await clickAndLook(paneId);
		pasteImage(paneId);
		await clickAndLook("3");
		studio.finishUpload(PHOTO);
		await wait(50);
		expect(doc.saved).toContain(`![photo](${PHOTO.url})`);
		expect(studio.toasts).toEqual([]);
	});

	it("lands in a pane that was not active when the file came", async () => {
		const doc = addDocument("a", "Hello.\n");
		await open(pane("1"), pane("2"));
		pasteImage("2");
		await wait(20);
		studio.finishUpload(PHOTO);
		await wait(50);
		expect(doc.saved).toContain(`![photo](${PHOTO.url})`);
		expect(studio.activePaneId).toBe("2");
		expect(studio.toasts).toEqual([]);
	});

	it.each([
		"rich",
		"raw",
	] as const)("tells the writer when the %s pane left the document and came back", async (mode) => {
		addDocument("b", "Beta.\n");
		const doc = addDocument("a", "Alpha.\n");
		await open(pane("1", mode));
		pasteImage("1");
		show(pane("1", mode, "b"));
		await wait(200);
		show(pane("1", mode));
		await wait(200);
		studio.finishUpload(PHOTO);
		await wait(100);
		expect(doc.saved).toBe("Alpha.\n");
		expect(studio.toasts).toHaveLength(1);
	});
});

describe("the caret when the mode changes", () => {
	const TEXT =
		"---\ntitle: A long enough title\n---\n\n# Alpha head\n\nBravo **charlie** delta.\n\n- echo\n- foxtrot\n\n| golf | hotel |\n| --- | --- |\n| india | juliet |\n\nKilo [lima](https://example.com) mike\n";
	const words =
		"Alpha head Bravo charlie delta. echo foxtrot india juliet lima mike".split(
			" ",
		);

	function richPlaceAfter(word: string): number {
		const { pmView } = editorsOf("1");
		let at = -1;
		pmView.state.doc.descendants((node, pos) => {
			const index = node.text?.indexOf(word) ?? -1;
			if (index >= 0) at = pos + index + word.length;
		});
		return at;
	}

	it.each(words)("stays after %s from Rich to Raw and back", async (word) => {
		addDocument("a", TEXT);
		await open(pane("1"));
		const { pmView, cmView } = editorsOf("1");
		const inRich = richPlaceAfter(word);
		pmView.dispatch(
			pmView.state.tr.setSelection(
				TextSelection.create(pmView.state.doc, inRich),
			),
		);
		switchModeTo("raw");
		await vi.waitFor(() =>
			expect(
				cmView.state.sliceDoc(0, cmView.state.selection.main.head),
			).toMatch(new RegExp(`${word.replace(".", "\\.")}(\\]\\(.*\\))?$`)),
		);
		switchModeTo("rich");
		await wait(100);
		expect(pmView.state.selection.head).toBe(inRich);
	});

	it("selects the right words when a panel shows a passage in Rich", async () => {
		addDocument("a", TEXT);
		await open(pane("1"));
		const from = TEXT.indexOf("juliet");
		studio.registry
			?.getPrimaryHandle("a" as Id<"documents">, "1")
			?.showRange?.(from, TEXT.indexOf("mike") + 4);
		const { doc, selection } = editorsOf("1").pmView.state;
		expect(doc.textBetween(selection.from, selection.to, " ")).toMatch(
			/^juliet\s+Kilo lima mike$/,
		);
	});

	it("survives a look at the preview", async () => {
		addDocument("a", TEXT);
		await open(pane("1", "raw"));
		const { pmView, cmView } = editorsOf("1");
		cmView.dispatch({
			selection: { anchor: TEXT.indexOf("foxtrot") + "foxtrot".length },
		});
		switchModeTo("preview");
		await wait(100);
		switchModeTo("rich");
		await vi.waitFor(() =>
			expect(pmView.state.selection.head).toBe(richPlaceAfter("foxtrot")),
		);
	});
});
