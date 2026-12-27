import { EditorView } from "@codemirror/view";
import { Editor } from "@milkdown/core";
import { TextSelection } from "@milkdown/prose/state";
import { getCM, Vim } from "@replit/codemirror-vim";
import { type ComponentProps, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import type { EditorChange, EditorHandle } from "@/lib/editor/handle";
import { HeldPlaces } from "@/lib/editor/held-places";
import { GroupingController } from "@/lib/history/grouping";
import type { Mode } from "@/lib/modes/types";
import {
	DocumentModelRegistry,
	type PaneRegistration,
} from "@/lib/workspace/document-registry";

type Doc = {
	sync: object | null;
	history: object | null;
	saved: string;
	steps: string[];
	receive: (handle: EditorHandle, markdown: string) => void;
};
type Pane = {
	paneId: string;
	documentId: string;
	mode: Mode;
	caret?: number;
};
type Image = { url: string; alt: string };

const studio = vi.hoisted(() => ({
	registry: null as DocumentModelRegistry | null,
	docs: new Map<string, unknown>(),
	activePaneId: "1",
	setMode: (_paneId: string, _mode: string) => {},
	finishUpload: (_image: Image) => {},
	failUpload: (_error: Error) => {},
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
		new Promise<Image>((resolve, reject) => {
			studio.finishUpload = resolve;
			studio.failUpload = reject;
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
		panes.map(({ paneId, documentId, mode, caret }) => {
			const props: ComponentProps<typeof PaneEditor> = {
				leaf: {
					type: "pane",
					paneId,
					documentId: documentId as Id<"documents">,
					mode,
					viewState: {
						selection: caret ? { anchor: caret, head: caret } : null,
						scrollTop: 0,
					},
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
	const doc: Doc = {
		sync: null,
		history: null,
		saved,
		steps: [],
		receive: (handle, markdown) => {
			handle.takeChanges?.(markdown);
			texts.set("theirs", markdown);
			head = "theirs";
			grouping.setCurrent(head, markdown);
			publish(markdown);
			show(...panes);
		},
	};
	const grouping = new GroupingController({
		rootNodeId: "root",
		rootMarkdown: saved,
		onCommit: ({ nodeId, markdown }) => {
			texts.set(nodeId, markdown);
			doc.steps.push(markdown);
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

function positionAfter(paneId: string, words: string): number {
	const { registration, pmView, cmView } = editorsOf(paneId);
	if (registration.mode !== "rich")
		return cmView.state.doc.toString().indexOf(words) + words.length;
	let at = -1;
	pmView.state.doc.descendants((node, pos) => {
		const index = node.text?.indexOf(words) ?? -1;
		if (index >= 0) at = pos + index + words.length;
	});
	return at;
}

function putCaret(paneId: string, after: string) {
	const { registration, pmView, cmView } = editorsOf(paneId);
	const at = positionAfter(paneId, after);
	if (registration.mode !== "rich") {
		cmView.dispatch({ selection: { anchor: at } });
		return;
	}
	const { doc, tr } = pmView.state;
	pmView.dispatch(tr.setSelection(TextSelection.create(doc, at)));
}

function typeAtCaret(paneId: string, text: string) {
	const { registration, pmView, cmView } = editorsOf(paneId);
	if (registration.mode === "rich")
		pmView.dispatch(pmView.state.tr.insertText(text));
	else cmView.dispatch(cmView.state.replaceSelection(text));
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

	const LINES = "First line here.\n\nSecond line here.\n";
	const IMAGE = `![photo](${PHOTO.url})`;
	const MODES = ["rich", "raw", "vim"] as const;

	async function pasteAfterSecondLine(mode: Mode) {
		const doc = addDocument("a", LINES);
		await open(pane("1", mode));
		click("1");
		const cm = getCM(editorsOf("1").cmView);
		if (mode === "vim" && cm) Vim.handleKey(cm, "i", "user");
		putCaret("1", "Second line");
		pasteImage("1");
		return doc;
	}

	it.each(
		MODES,
	)("stays where it was put while the writer types on in %s", async (mode) => {
		const doc = await pasteAfterSecondLine(mode);
		typeAtCaret("1", " and more w");
		studio.finishUpload(PHOTO);
		await wait(20);
		typeAtCaret("1", "ords");
		await wait(700);
		const text = `First line here.\n\nSecond line${IMAGE} and more words here.\n`;
		expect(textIn("1")).toBe(text);
		expect(doc.saved).toBe(text);
	});

	it.each(
		MODES,
	)("follows its place while the writer types above it in %s", async (mode) => {
		await pasteAfterSecondLine(mode);
		putCaret("1", "First line");
		typeAtCaret("1", " and more w");
		studio.finishUpload(PHOTO);
		await wait(20);
		typeAtCaret("1", "ords");
		expect(textIn("1")).toBe(
			`First line and more words here.\n\nSecond line${IMAGE} here.\n`,
		);
	});

	it.each(
		MODES,
	)("follows its place when another window's text arrives in %s", async (mode) => {
		const doc = await pasteAfterSecondLine(mode);
		const { richRef, cmRef } = editorsOf("1").registration;
		const handle = mode === "rich" ? richRef.current : cmRef.current;
		if (handle) doc.receive(handle, `New.\n\n${LINES}`);
		studio.finishUpload(PHOTO);
		await wait(20);
		expect(textIn("1")).toBe(
			`New.\n\nFirst line here.\n\nSecond line${IMAGE} here.\n`,
		);
	});

	it.each(
		MODES,
	)("leaves the caret after it when nothing was typed in %s", async (mode) => {
		await pasteAfterSecondLine(mode);
		studio.finishUpload(PHOTO);
		await wait(20);
		typeAtCaret("1", " next");
		expect(textIn("1")).toContain(`Second line${IMAGE} next here.\n`);
	});

	it.each(
		MODES,
	)("is not added in %s when its place was deleted, and the writer is told", async (mode) => {
		await pasteAfterSecondLine(mode);
		const { pmView, cmView } = editorsOf("1");
		if (mode === "rich") {
			const from = positionAfter("1", "Second");
			pmView.dispatch(pmView.state.tr.delete(from, from + 10));
		} else {
			const from = positionAfter("1", "Second");
			cmView.dispatch({ changes: { from, to: from + 10 } });
		}
		studio.finishUpload(PHOTO);
		await wait(20);
		expect(textIn("1")).toBe("First line here.\n\nSecond.\n");
		expect(studio.toasts).toHaveLength(1);
		expect(studio.toasts[0]).toContain("Image not added");
	});

	it.each(
		MODES,
	)("leaves the focus in the field the writer moved to in %s", async (mode) => {
		await pasteAfterSecondLine(mode);
		const field = document.body.appendChild(document.createElement("input"));
		field.focus();
		studio.finishUpload(PHOTO);
		await wait(20);
		expect(textIn("1")).toContain(IMAGE);
		expect(document.activeElement).toBe(field);
	});

	it.each(MODES)("is a step of its own in the history in %s", async (mode) => {
		const doc = await pasteAfterSecondLine(mode);
		typeAtCaret("1", " and");
		studio.finishUpload(PHOTO);
		await wait(20);
		typeAtCaret("1", " more");
		await wait(1000);
		expect(doc.steps).toEqual([
			"First line here.\n\nSecond line and here.\n",
			`First line here.\n\nSecond line${IMAGE} and here.\n`,
			`First line here.\n\nSecond line${IMAGE} and more here.\n`,
		]);
	});

	it.each(
		MODES,
	)("lands on the empty line it was put on in %s", async (mode) => {
		addDocument("a", "Hello.\n");
		await open(pane("1", mode));
		const { pmView, cmView } = editorsOf("1");
		if (mode === "rich") {
			putCaret("1", "Hello.");
			const enter = new KeyboardEvent("keydown", { key: "Enter" });
			pmView.someProp("handleKeyDown", (press) => press(pmView, enter));
		} else {
			const at = cmView.state.doc.length;
			cmView.dispatch({
				changes: { from: at, insert: "\n" },
				selection: { anchor: at + 1 },
			});
		}
		pasteImage("1");
		await wait(700);
		studio.finishUpload(PHOTO);
		await wait(20);
		expect(textIn("1")).toBe(`Hello.\n\n${IMAGE}\n`);
		expect(studio.toasts).toEqual([]);
	});

	it.each([
		["rich", "", `${IMAGE}Alpha beta gamma.`],
		...MODES.flatMap((mode) => [
			[mode, "Alpha beta", `Alpha beta${IMAGE} gamma.`] as const,
			[mode, "Alpha beta gamma.", `Alpha beta gamma.${IMAGE}`] as const,
		]),
	] as const)("stays in its paragraph in %s after %j when another window adds one above", async (mode, before, expected) => {
		const doc = addDocument("a", "Alpha beta gamma.\n");
		await open(pane("1", mode));
		click("1");
		const { registration, cmView } = editorsOf("1");
		const cm = getCM(cmView);
		if (mode === "vim" && cm) Vim.handleKey(cm, "i", "user");
		putCaret("1", before);
		pasteImage("1");
		const { richRef, cmRef } = registration;
		const handle = mode === "rich" ? richRef.current : cmRef.current;
		if (handle) doc.receive(handle, "Top.\n\nAlpha beta gamma.\n");
		studio.finishUpload(PHOTO);
		await wait(20);
		expect(textIn("1")).toBe(`Top.\n\n${expected}\n`);
		expect(studio.toasts).toEqual([]);
	});

	it("is refused with a message on Rich's empty last line when another window edits above", async () => {
		const doc = addDocument("a", "Hello.\n");
		await open(pane("1"));
		const { pmView, registration } = editorsOf("1");
		putCaret("1", "Hello.");
		const enter = new KeyboardEvent("keydown", { key: "Enter" });
		pmView.someProp("handleKeyDown", (press) => press(pmView, enter));
		pasteImage("1");
		const handle = registration.richRef.current;
		if (handle) doc.receive(handle, "Hello from another window.\n");
		studio.finishUpload(PHOTO);
		await wait(20);
		expect(textIn("1")).toBe("Hello from another window.\n");
		expect(studio.toasts).toHaveLength(1);
	});

	it.each([
		["Second", "Second line", `SecondX${IMAGE} here.`],
		["Second line", "Second", `SecondX${IMAGE} here.`],
		["Second line", "Second line he", `Second line${IMAGE}Xre.`],
		["Second line he", "Second line", `Second line${IMAGE}Xre.`],
	])("stays out of a selection beside it in Rich from %j to %j", async (anchorAfter, headAfter, expected) => {
		await pasteAfterSecondLine("rich");
		const { pmView } = editorsOf("1");
		const anchor = positionAfter("1", anchorAfter);
		const head = positionAfter("1", headAfter);
		const { doc, tr } = pmView.state;
		pmView.dispatch(tr.setSelection(TextSelection.create(doc, anchor, head)));
		studio.finishUpload(PHOTO);
		await wait(20);
		typeAtCaret("1", "X");
		expect(textIn("1")).toBe(`First line here.\n\n${expected}\n`);
	});

	it.each(
		MODES.flatMap((mode) => [
			[mode, "its upload fails"] as const,
			[mode, "its editor closes"] as const,
		]),
	)("holds no place in %s after %s", async (mode, end) => {
		const hold = vi.spyOn(HeldPlaces.prototype, "hold");
		await pasteAfterSecondLine(mode);
		const places = hold.mock.contexts[0] as HeldPlaces;
		const place = hold.mock.results[0]?.value;
		hold.mockRestore();
		expect(places.find(place)).not.toBeNull();
		if (end === "its upload fails") studio.failUpload(new Error("no network"));
		else root.render(null);
		await wait(50);
		expect(places.find(place)).toBeNull();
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

	it("stays with its document when the pane goes from Preview to another", async () => {
		addDocument("a", TEXT);
		addDocument("c", TEXT);
		await open(pane("1", "raw"), pane("2", "raw", "c"));
		editorsOf("1").cmView.dispatch({
			selection: { anchor: TEXT.indexOf("foxtrot") },
		});
		switchModeTo("preview");
		await wait(100);
		show({ ...pane("1", "raw", "c"), caret: 40 }, pane("2", "raw", "c"));
		await wait(100);
		expect(editorsOf("1").cmView.state.selection.main.head).toBe(40);
	});
});

describe("a document whose history is still loading", () => {
	const SAVED = "---\ntitle: Essay\n---\n\nFirst.\n\nLast.\n";
	const paneOf = (paneId: string) =>
		document.querySelector<HTMLElement>(`[data-pane-id="${paneId}"]`);
	const noticeIn = (paneId: string) =>
		paneOf(paneId)?.querySelector("[data-slot=alert]")?.textContent ?? null;
	const richIn = (paneId: string) =>
		paneOf(paneId)?.querySelector<HTMLElement>(".ProseMirror") ?? null;
	const codeIn = (paneId: string) =>
		paneOf(paneId)?.querySelector<HTMLElement>(".cm-content") ?? null;
	const headerIn = (paneId: string) =>
		paneOf(paneId)?.querySelector<HTMLElement>("[data-doc-header]") ?? null;
	const caretIn = (paneId: string) =>
		editorsOf(paneId).registration.richRef.current?.exportCaret().head;
	const surfaceIn = (paneId: string, mode: Mode) =>
		mode === "rich" ? richIn(paneId) : codeIn(paneId);

	function addOpening(id: string, text: string, retryOpen?: () => void) {
		const doc = addDocument(id, text);
		const ready = doc.sync;
		const showOpening = (openingMarkdown: string) => {
			doc.sync = {
				...ready,
				markdown: null,
				openingMarkdown,
				projectionGeneration: `${id}:0`,
				retryOpen: retryOpen ?? null,
			};
		};
		showOpening(text);
		return {
			doc,
			showOpening,
			finish: (now: Partial<typeof ready> = {}) => {
				doc.sync = { ...ready, ...now };
				show(...panes);
			},
		};
	}

	const takesTyping = (paneId: string, mode: Mode = "rich") =>
		vi.waitFor(() => {
			expect(surfaceIn(paneId, mode)?.isContentEditable).toBe(true);
			expect(registrations.has(paneId)).toBe(true);
		});

	async function showOpen(...opened: Pane[]) {
		show(...opened);
		await vi.waitFor(() => {
			for (const { paneId, mode } of opened)
				expect(surfaceIn(paneId, mode)?.textContent).toContain("First.");
		});
		await wait(40);
	}

	function pressKeys(surface: HTMLElement | null) {
		if (!surface) throw new Error("no editor");
		surface.focus();
		for (const type of ["keydown", "keypress", "keyup"])
			surface.dispatchEvent(
				new KeyboardEvent(type, { key: "x", bubbles: true, cancelable: true }),
			);
	}

	it.each([
		"rich",
		"raw",
		"vim",
	] as const)("can be read in %s, and takes no change until it is there", async (mode) => {
		const { doc, finish } = addOpening("a", SAVED);
		await showOpen(pane("1", mode));
		const surface = surfaceIn("1", mode);
		const text = surface?.textContent;
		expect(surface?.getAttribute("contenteditable")).toBe("false");
		expect(registrations.size).toBe(0);
		expect(noticeIn("1")).toBeNull();

		pressKeys(surface);
		await vi.waitFor(() => expect(noticeIn("1")).toContain("type in a moment"));
		window.dispatchEvent(
			new CustomEvent("recto:format", { detail: { command: "heading1" } }),
		);
		expect(surface?.textContent).toBe(text);
		expect(headerIn("1")?.hasAttribute("inert")).toBe(true);

		finish();
		await takesTyping("1", mode);
		expect(surfaceIn("1", mode)).toBe(surface);
		expect(surface?.getAttribute("contenteditable")).toBe("true");
		expect(headerIn("1")?.hasAttribute("inert")).toBe(false);
		expect(noticeIn("1")).toBeNull();
		expect(textIn("1")).toBe(SAVED);
		type("1", "First.", " More.");
		await vi.waitFor(() =>
			expect(doc.saved).toBe(SAVED.replace("First.", "First. More.")),
		);
	});

	it.each([
		"rich",
		"raw",
	] as const)("writes nothing again in %s when the editor takes over", async (mode) => {
		const long = `First.\n\n${Array.from({ length: 80 }, (_, line) => `Line ${line}.`).join("\n\n")}\n`;
		const { finish } = addOpening("a", long);
		await showOpen(pane("1", mode));
		const surface = surfaceIn("1", mode);
		if (!surface) throw new Error("no editor");
		const seeds = vi.fn();
		const observer = new MutationObserver(seeds);
		observer.observe(surface, { childList: true });
		finish();
		await takesTyping("1", mode);
		await wait(50);
		observer.disconnect();
		expect(seeds).not.toHaveBeenCalled();
	});

	it("shows newer text from another window, before and after the history is there", async () => {
		const { showOpening, finish } = addOpening("a", SAVED);
		await showOpen(pane("1"));
		showOpening(SAVED.replace("First", "Second"));
		show(...panes);
		await vi.waitFor(() =>
			expect(richIn("1")?.textContent).toContain("Second."),
		);
		finish({ markdown: SAVED.replace("First", "Third") });
		await takesTyping("1");
		await vi.waitFor(() =>
			expect(textIn("1")).toBe(SAVED.replace("First", "Third")),
		);
	});

	it("goes to another way to write, and to Preview, without a save", async () => {
		const { doc, finish } = addOpening("a", SAVED);
		await showOpen(pane("1"));
		switchModeTo("raw");
		await vi.waitFor(() => expect(codeIn("1")?.textContent).toContain("Last."));
		switchModeTo("preview");
		await vi.waitFor(() =>
			expect(paneOf("1")?.textContent).not.toContain("Last."),
		);
		switchModeTo("rich");
		await vi.waitFor(() => expect(richIn("1")?.textContent).toContain("Last."));
		finish();
		await takesTyping("1");
		expect(textIn("1")).toBe(SAVED);
		expect(doc.saved).toBe(SAVED);
	});

	it("never shows one document's text in another", async () => {
		const first = addOpening("a", SAVED);
		const second = addOpening("b", SAVED.replace("First", "Other"));
		await showOpen(pane("1"));
		show(pane("1", "rich", "b"));
		await vi.waitFor(() =>
			expect(richIn("1")?.textContent).toContain("Other."),
		);
		first.finish();
		await wait(150);
		expect(richIn("1")?.textContent).toContain("Other.");
		expect(richIn("1")?.getAttribute("contenteditable")).toBe("false");
		second.finish();
		await takesTyping("1");
		expect(textIn("1")).toBe(SAVED.replace("First", "Other"));
	});

	it("opens in two panes that then share what is typed", async () => {
		const { doc, finish } = addOpening("a", SAVED);
		await showOpen(pane("1"), pane("2", "raw"));
		finish();
		await takesTyping("1");
		await takesTyping("2", "raw");
		await wait(100);
		type("1", "First.", " More.");
		const typed = SAVED.replace("First.", "First. More.");
		await vi.waitFor(
			() =>
				expect([textIn("1"), textIn("2"), doc.saved]).toEqual([
					typed,
					typed,
					typed,
				]),
			{ timeout: 3_000 },
		);
	});

	it("keeps the last words when the document has to open again", async () => {
		const { doc, showOpening, finish } = addOpening("a", SAVED);
		await showOpen(pane("1"));
		finish();
		await takesTyping("1");
		type("1", "First.", " More.");
		doc.sync = { ...doc.sync, markdown: null, openingMarkdown: null };
		show(...panes);
		const typed = SAVED.replace("First.", "First. More.");
		await vi.waitFor(() => expect(richIn("1")).toBeNull());
		expect(doc.saved).toBe(typed);

		showOpening(typed);
		show(...panes);
		await vi.waitFor(() => expect(richIn("1")?.textContent).toContain("More."));
		expect(richIn("1")?.isContentEditable).toBe(false);
		finish({ markdown: typed, projectionGeneration: "a:again" });
		await takesTyping("1");
		expect(textIn("1")).toBe(typed);
	});

	const NEWER = SAVED.replace("First.", "First, from another window.");

	async function openAgain(early: string | null) {
		const { doc, finish } = addOpening("a", SAVED);
		finish();
		for (const { paneId, mode } of panes)
			if (mode !== "preview") await takesTyping(paneId, mode);
		await wait(40);
		doc.sync = { ...doc.sync, markdown: null, openingMarkdown: null };
		show(...panes);
		await vi.waitFor(() =>
			expect(document.querySelector(".ProseMirror")).toBeNull(),
		);
		const next = addOpening("a", NEWER);
		if (early === null)
			next.doc.sync = { ...next.doc.sync, openingMarkdown: null };
		else next.showOpening(early);
		show(...panes);
		await wait(120);
		return {
			doc: next.doc,
			finish: () => next.finish({ projectionGeneration: "again" }),
		};
	}

	const EARLY = [
		["after its older text", SAVED],
		["after the same text", NEWER],
		["with no early text", null],
	] as const;
	const LENSES = ["rich", "raw", "vim"] as const;
	const ways = LENSES.flatMap((mode) =>
		EARLY.flatMap(([when, early]) =>
			[1, 2].map((count) => ({ mode, when, early, count })),
		),
	);

	it.each(
		ways,
	)("opens again in $mode, $when, with $count open, on the newest text", async ({
		mode,
		early,
		count,
	}) => {
		const all = [pane("1", mode), pane("2", mode === "rich" ? "raw" : "rich")];
		show(...all.slice(0, count));
		const { doc, finish } = await openAgain(early);
		finish();
		await takesTyping("1", mode);
		type("1", "window.", " More.");
		const typed = NEWER.replace("window.", "window. More.");
		await vi.waitFor(
			() => {
				expect(doc.saved).toBe(typed);
				for (const { paneId } of panes) expect(textIn(paneId)).toBe(typed);
			},
			{ timeout: 3_000 },
		);
	});

	it("opens again in Preview on the newest text", async () => {
		show(pane("1", "preview"));
		const { doc, finish } = await openAgain(SAVED);
		finish();
		await vi.waitFor(() =>
			expect(paneOf("1")?.textContent).toContain("from another window"),
		);
		switchModeTo("rich");
		await takesTyping("1");
		await vi.waitFor(() => expect(textIn("1")).toBe(NEWER));
		type("1", "window.", " More.");
		await vi.waitFor(() =>
			expect(doc.saved).toBe(NEWER.replace("window.", "window. More.")),
		);
	});

	it.each([
		["Preview", "preview"],
		["Raw", "raw"],
	] as const)("restores the saved caret once after a look at %s", async (_, mode) => {
		const { finish } = addOpening("a", SAVED);
		await showOpen({ ...pane("1"), caret: 4 });
		switchModeTo(mode);
		await wait(120);
		switchModeTo("rich");
		await vi.waitFor(() => expect(richIn("1")?.textContent).toContain("Last."));
		await wait(60);
		finish();
		await takesTyping("1");
		await wait(100);
		expect(caretIn("1")).toBe(4);
	});

	const codeViewIn = (paneId: string) => {
		const code = codeIn(paneId);
		const view = code && EditorView.findFromDOM(code);
		if (!view) throw new Error("no code editor");
		return view;
	};

	it.each([
		["raw", "vim"],
		["vim", "raw"],
	] as const)("keeps the reader's caret from %s to %s", async (from, to) => {
		const { finish } = addOpening("a", SAVED);
		await showOpen({ ...pane("1", from), caret: 4 });
		const view = codeViewIn("1");
		expect(view.state.selection.main.head).toBe(4);
		view.dispatch({ selection: { anchor: 30 } });
		switchModeTo(to);
		await vi.waitFor(() => expect(panes[0]?.mode).toBe(to));
		await wait(60);
		expect(view.state.selection.main.head).toBe(30);
		finish();
		await takesTyping("1", to);
		await wait(60);
		expect(view.state.selection.main.head).toBe(30);
	});

	it("restores the saved caret when Preview goes to Rich for the first time", async () => {
		addDocument("a", SAVED);
		show({ ...pane("1", "preview"), caret: 4 });
		await vi.waitFor(() => expect(paneOf("1")?.textContent).toContain("Last."));
		await wait(80);
		switchModeTo("rich");
		await takesTyping("1");
		await vi.waitFor(() => expect(caretIn("1")).toBe(4));
	});

	it("restores the saved caret when Raw goes to Vim at once", async () => {
		addOpening("a", SAVED);
		show({ ...pane("1", "raw"), caret: 4 });
		await vi.waitFor(
			() => expect(codeIn("1")?.textContent).toContain("Last."),
			{ interval: 1 },
		);
		flushSync(() => show({ ...pane("1", "vim"), caret: 4 }));
		await wait(60);
		expect(codeViewIn("1").state.selection.main.head).toBe(4);
	});

	it("keeps the held text when the focus moves while Rich is being made", async () => {
		const held = "Beta. Held.\n";
		const doc = addDocument("b", "Beta.\n");
		doc.history = { ...doc.history, getHeldText: () => held };
		addDocument("a", SAVED);
		await open(pane("1", "raw"), pane("2", "raw", "b"));
		const showWith = (activePaneId: string) => {
			studio.activePaneId = activePaneId;
			flushSync(() => show(pane("1", "rich", "b"), pane("2", "raw", "b")));
		};
		for (const activePaneId of ["1", "2", "1"]) showWith(activePaneId);
		expect(
			document.querySelector('[data-pane-id="1"] .ProseMirror'),
		).toBeNull();
		await takesTyping("1");
		await wait(100);
		expect(textIn("1")).toBe(held);
	});

	function holdRich() {
		let letGo = () => {};
		const held = new Promise<void>((resolve) => {
			letGo = resolve;
		});
		const make = Editor.make.bind(Editor);
		const made = vi.spyOn(Editor, "make").mockImplementation(() => {
			const editor = make();
			const { create } = editor;
			return Object.assign(editor, { create: () => held.then(create) });
		});
		onTestFinished(() => made.mockRestore());
		return async () => {
			letGo();
			await wait(100);
		};
	}

	it.each([
		["another document", "1"],
		["another document", "2"],
		["another mode", "1"],
	] as const)("keeps the newest text when an older one arrives while Rich is made for %s, with pane %s active", async (what, active) => {
		const newest = "Beta. Newest.\n";
		const doc = addDocument("b", "Beta.\n");
		doc.history = { ...doc.history, getHeldText: () => newest };
		addDocument("a", SAVED);
		await open(pane("1", "raw"), pane("2", "raw", "b"));
		editorsOf("2").registration.cmRef.current?.seed(newest, {
			programmatic: true,
		});
		const letRichGo = holdRich();
		studio.activePaneId = active;
		if (what === "another mode") {
			show(pane("1", "raw", "b"), pane("2", "raw", "b"));
			await wait(80);
			switchModeTo("rich");
		} else show(pane("1", "rich", "b"), pane("2", "raw", "b"));
		await wait(80);
		doc.sync = {
			...doc.sync,
			markdown: "Beta. Older.\n",
			projectionGeneration: "b:older",
		};
		show(...panes);
		await wait(40);
		expect(richIn("1")).toBeNull();
		await letRichGo();
		expect([textIn("1"), textIn("2")]).toEqual([newest, newest]);
	});

	it.each([
		["raw", null],
		["vim", null],
		["raw", 4],
	] as const)("shows the text of the history when %s comes back before Rich is made, with the caret at %s", async (mode, caret) => {
		addDocument("b", "Beta.\n");
		show(pane("1", mode, "b"));
		await takesTyping("1", mode);
		await wait(40);
		const letRichGo = holdRich();
		const { doc, finish } = addOpening("a", "First.\n\nEarly.\n");
		const showIn = (next: Mode) =>
			show({ ...pane("1", next), caret: caret ?? undefined });
		showIn(mode);
		await vi.waitFor(() =>
			expect(codeIn("1")?.textContent).toContain("Early."),
		);
		await wait(40);
		showIn("rich");
		await wait(40);
		const history = "First.\n\nFrom the history.\n";
		finish({ markdown: history });
		await wait(40);
		switchModeTo(mode);
		await takesTyping("1", mode);
		await wait(60);
		const view = codeViewIn("1");
		expect(view.state.doc.toString()).toBe(history);
		expect(view.state.selection.main.head).toBe(caret ?? 0);
		view.dispatch({ changes: { from: history.length - 2, insert: "!" } });
		const typed = history.replace("history.", "history!.");
		await vi.waitFor(() => expect(doc.saved).toBe(typed));
		await letRichGo();
		expect(textIn("1")).toBe(typed);
	});

	it("keeps the header out of reach, and takes the title that arrives", async () => {
		const { showOpening, finish } = addOpening("a", SAVED);
		await showOpen(pane("1"));
		const title = headerIn("1")?.querySelector("textarea");
		expect(title?.closest("[inert]")).toBeTruthy();
		showOpening(SAVED.replace("Essay", "Second title"));
		show(...panes);
		await vi.waitFor(() => expect(title?.value).toBe("Second title"));
		finish({ markdown: SAVED.replace("Essay", "Third title") });
		await vi.waitFor(() => expect(title?.value).toBe("Third title"));
		expect(title?.closest("[inert]")).toBeNull();
	});

	it.each([
		["early", SAVED],
		["late", null],
	] as const)("takes the title that arrives %s while the writer is in the title of another pane", async (_, early) => {
		studio.activePaneId = "2";
		addDocument("b", "---\ntitle: Other\n---\n\nBeta.\n");
		show(pane("2", "rich", "b"));
		await takesTyping("2");
		await vi.waitFor(() => expect(document.activeElement).toBe(richIn("2")));
		headerIn("2")?.querySelector("textarea")?.focus();
		const { doc, finish } = addOpening("a", SAVED);
		doc.sync = { ...doc.sync, openingMarkdown: early };
		show(pane("2", "rich", "b"), pane("1"));
		await wait(120);
		finish();
		await takesTyping("1");
		await vi.waitFor(() =>
			expect(headerIn("1")?.querySelector("textarea")?.value).toBe("Essay"),
		);
		expect(document.activeElement).toBe(
			headerIn("2")?.querySelector("textarea"),
		);
	});

	it.each([
		"rich",
		"raw",
		"vim",
		"preview",
	] as const)("gives %s the focus when another document takes typing", async (mode) => {
		addDocument("b", "Beta.\n");
		show(pane("1", mode, "b"));
		if (mode !== "preview") await takesTyping("1", mode);
		await wait(150);
		(document.activeElement as HTMLElement | null)?.blur();
		const { finish } = addOpening("a", SAVED);
		show(pane("1", mode));
		await wait(200);
		const text = () =>
			mode === "preview"
				? paneOf("1")?.querySelector("article")?.closest("[tabindex]")
				: mode === "rich"
					? richIn("1")
					: codeIn("1");
		finish();
		if (mode !== "preview") await takesTyping("1", mode);
		await vi.waitFor(() => {
			expect(text()).toBeTruthy();
			expect(
				document.activeElement === text() ||
					text()?.contains(document.activeElement),
			).toBe(true);
		});
	});

	it("keeps the text and gives another try when the history cannot load", async () => {
		const retry = vi.fn();
		addOpening("a", SAVED, retry);
		await showOpen(pane("1"));
		expect(noticeIn("1")).toContain("Your text is safe.");
		paneOf("1")
			?.querySelector<HTMLButtonElement>("[data-slot=alert] button")
			?.click();
		expect(retry).toHaveBeenCalledOnce();
		expect(richIn("1")?.textContent).toContain("Last.");
	});
});
