import { redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { redo as pmRedo, undo as pmUndo } from "@milkdown/prose/history";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import LocalPage from "@/app/local/page";
import { codeEditor } from "@/lib/editor/load";
import {
	MilkdownEditor,
	type MilkdownEditorHandle,
} from "@/lib/editor/milkdown";
import { fileContents, readLocalFile, saveLocalFile } from "./file";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

it("preserves the BOM, CRLF and missing final newline", async () => {
	const source = "\uFEFF# Title\r\n\r\nbody";
	const file = await readLocalFile(new File([source], "note.MD"));
	expect(file.text).toBe("# Title\n\nbody");
	expect(fileContents(file.original, `${file.text}!`)).toBe(`${source}!`);
});

it("rejects invalid UTF-8 and non-Markdown files", async () => {
	await expect(
		readLocalFile(new File([new Uint8Array([255])], "bad.md")),
	).rejects.toThrow();
	await expect(readLocalFile(new File(["text"], "bad.html"))).rejects.toThrow();
});

it("leaves external edits alone and aborts failed writes", async () => {
	const stream = {
		write: vi.fn().mockRejectedValue(new Error("full")),
		close: vi.fn(),
		abort: vi.fn().mockResolvedValue(undefined),
	};
	const handle = {
		getFile: async () => new File(["other"], "note.md"),
		createWritable: vi.fn(async () => stream),
	};
	expect(await saveLocalFile(handle, "old", "new")).toBe(false);
	expect(handle.createWritable).not.toHaveBeenCalled();
	await expect(saveLocalFile(handle, "other", "new")).rejects.toThrow("full");
	expect(stream.abort).toHaveBeenCalledOnce();
	expect(stream.close).not.toHaveBeenCalled();
});

function button(name: string) {
	const button = Array.from(document.querySelectorAll("button")).find(
		(el) => el.textContent === name,
	);
	if (!button) throw new Error(name);
	return button;
}

function view() {
	const element = document.querySelector(".cm-content");
	if (!(element instanceof HTMLElement)) throw new Error("No editor");
	const view = EditorView.findFromDOM(element);
	if (!view) throw new Error("No view");
	return view;
}

function guarded() {
	return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

it("retains source through all modes and guards a downloaded draft", async ({
	onTestFinished,
}) => {
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	onTestFinished(() => root.unmount());
	root.render(<LocalPage />);
	await vi.waitFor(() => expect(document.querySelector("input")).toBeTruthy());
	const input = document.querySelector("input");
	if (!input) throw new Error("Missing picker");
	const choose = () => {
		Object.defineProperty(input, "files", {
			configurable: true,
			value: [new File(["* item"], "draft.md")],
		});
		input.dispatchEvent(new Event("change", { bubbles: true }));
	};
	choose();
	await vi.waitFor(() => expect(view().state.doc.toString()).toBe("* item"));
	view().dispatch({ changes: { from: 6, insert: "!" } });
	expect(guarded()).toBe(true);
	expect(undo(view())).toBe(true);
	expect(view().state.doc.toString()).toBe("* item");
	expect(redo(view())).toBe(true);
	button("Vim").click();
	await vi.waitFor(() =>
		expect(button("Vim").getAttribute("aria-pressed")).toBe("true"),
	);
	button("Rich text").click();
	await vi.waitFor(() =>
		expect(document.querySelector(".ProseMirror")?.textContent).toContain(
			"item!",
		),
	);
	button("Preview").click();
	await vi.waitFor(() =>
		expect(document.querySelector("article")?.textContent).toContain("item!"),
	);
	const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local");
	const click = vi
		.spyOn(HTMLAnchorElement.prototype, "click")
		.mockImplementation(() => {});
	button("Download a copy").click();
	expect(click.mock.contexts[0]).toHaveProperty("download", "draft.md");
	const blob = url.mock.calls[0]?.[0];
	if (!(blob instanceof Blob)) throw new Error("Missing download");
	expect(await blob.text()).toBe("* item!");
	expect(guarded()).toBe(true);
	expect(document.querySelectorAll("h1")).toHaveLength(1);
	expect(document.querySelector("h1")?.textContent).toBe("draft.md");
	choose();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alertdialog"]')).toBeTruthy(),
	);
	button("Cancel").click();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alertdialog"]')).toBeNull(),
	);
	expect(document.querySelector("article")?.textContent).toContain("item!");
});

it("keeps edits made during a save dirty until the next save", async ({
	onTestFinished,
}) => {
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	onTestFinished(() => root.unmount());
	let disk = "a";
	const pending = Promise.withResolvers<void>();
	const close = vi.fn(() => pending.promise);
	vi.stubGlobal("showOpenFilePicker", async () => [
		{
			getFile: async () => new File([disk], "file.md"),
			createWritable: async () => ({
				write: async (value: string) => {
					disk = value;
				},
				close,
			}),
		},
	]);
	root.render(<LocalPage />);
	await vi.waitFor(() => expect(button("Open local file")).toBeTruthy());
	button("Open local file").click();
	await vi.waitFor(() => expect(view().state.doc.toString()).toBe("a"));
	view().dispatch({ changes: { from: 1, insert: "b" } });
	button("Save").click();
	await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
	view().dispatch({ changes: { from: 2, insert: "c" } });
	pending.resolve();
	await vi.waitFor(() => expect(button("Save").disabled).toBe(false));
	expect(disk).toBe("ab");
	expect(guarded()).toBe(true);
	button("Save").click();
	await vi.waitFor(() => expect(guarded()).toBe(false));
	expect(disk).toBe("abc");
});

it("supports local undo and redo in Rich mode only when localHistory is enabled", async ({
	onTestFinished,
}) => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const localRef = createRef<MilkdownEditorHandle>();
	const cloudRef = createRef<MilkdownEditorHandle>();
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	onTestFinished(() => act(() => root.unmount()));

	await act(async () => {
		root.render(
			<>
				<MilkdownEditor ref={localRef} localHistory />
				<MilkdownEditor ref={cloudRef} />
			</>,
		);
	});

	const localView = await vi.waitFor(
		() => {
			const mounted = localRef.current?.getPmView();
			if (!mounted) throw new Error("not mounted");
			return mounted;
		},
		{ timeout: 10_000 },
	);
	const cloudView = await vi.waitFor(
		() => {
			const mounted = cloudRef.current?.getPmView();
			if (!mounted) throw new Error("not mounted");
			return mounted;
		},
		{ timeout: 10_000 },
	);

	localRef.current?.seed("Hello world.\n", { programmatic: true });
	cloudRef.current?.seed("Hello world.\n", { programmatic: true });

	localView.dispatch(localView.state.tr.delete(1, 7));
	expect(localView.state.doc.textContent).toBe("world.");

	expect(pmUndo(localView.state, localView.dispatch)).toBe(true);
	expect(localView.state.doc.textContent).toBe("Hello world.");
	expect(pmRedo(localView.state, localView.dispatch)).toBe(true);
	expect(localView.state.doc.textContent).toBe("world.");

	const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
	localView.dom.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "z",
			metaKey: mac,
			ctrlKey: !mac,
			bubbles: true,
			cancelable: true,
		}),
	);
	expect(localView.state.doc.textContent).toBe("Hello world.");

	localView.dom.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "z",
			metaKey: mac,
			ctrlKey: !mac,
			shiftKey: true,
			bubbles: true,
			cancelable: true,
		}),
	);
	expect(localView.state.doc.textContent).toBe("world.");

	cloudView.dispatch(cloudView.state.tr.delete(1, 7));
	expect(pmUndo(cloudView.state, cloudView.dispatch)).toBe(false);
	expect(cloudView.state.doc.textContent).toBe("world.");
});

it("applies SelectionToolbar Bold and Link on /local Rich mode and marks the file dirty", async ({
	onTestFinished,
}) => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	onTestFinished(() => act(() => root.unmount()));

	await act(async () => {
		root.render(<LocalPage />);
	});
	const input = document.querySelector("input");
	if (!input) throw new Error("Missing picker");
	Object.defineProperty(input, "files", {
		configurable: true,
		value: [new File(["Hello world.\n"], "draft.md")],
	});
	await act(async () => {
		input.dispatchEvent(new Event("change", { bubbles: true }));
	});
	await vi.waitFor(() =>
		expect(view().state.doc.toString()).toBe("Hello world.\n"),
	);

	await act(async () => {
		button("Rich text").click();
	});
	await vi.waitFor(
		() => {
			if (
				!document
					.querySelector(".ProseMirror")
					?.textContent?.includes("Hello world.")
			)
				throw new Error("Rich not ready");
		},
		{ timeout: 10_000 },
	);

	const boldBtn = await vi.waitFor(() => {
		const el = document.querySelector<HTMLButtonElement>(
			'.recto-selection-toolbar button[aria-label="Bold"]',
		);
		if (!el) throw new Error("No Bold button");
		return el;
	});

	const selectFirstWord = () => {
		const editorEl = document.querySelector<HTMLElement>(".ProseMirror");
		editorEl?.focus();
		const textNode = document.querySelector(".ProseMirror p")?.firstChild;
		if (!textNode) throw new Error("No text node");
		const range = document.createRange();
		range.setStart(textNode, 0);
		range.setEnd(textNode, 5);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
		document.dispatchEvent(new Event("selectionchange"));
	};

	await act(async () => {
		selectFirstWord();
	});
	await act(async () => {
		boldBtn.click();
	});
	await vi.waitFor(() =>
		expect(document.querySelector(".ProseMirror strong")?.textContent).toBe(
			"Hello",
		),
	);
	expect(guarded()).toBe(true);
	expect(document.querySelector('[role="status"]')?.textContent).toContain(
		"Unsaved changes",
	);

	const linkBtn = document.querySelector<HTMLButtonElement>(
		'.recto-selection-toolbar button[aria-label="Link"]',
	);
	if (!linkBtn) throw new Error("No Link button");
	await act(async () => {
		linkBtn.click();
	});
	const urlInput = await vi.waitFor(
		() => {
			const el = document.querySelector<HTMLInputElement>(
				'[role="dialog"] input',
			);
			if (!el) throw new Error("AskHost dialog not open");
			return el;
		},
		{ timeout: 10_000 },
	);
	const setter = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	await act(async () => {
		setter?.call(urlInput, "https://example.com");
		urlInput.dispatchEvent(new Event("input", { bubbles: true }));
	});
	const submit = document.querySelector<HTMLButtonElement>(
		'[role="dialog"] button[type="submit"]',
	);
	if (!submit) throw new Error("No submit button");
	await act(async () => {
		submit.click();
	});
	await vi.waitFor(() =>
		expect(document.querySelector(".ProseMirror a")?.getAttribute("href")).toBe(
			"https://example.com",
		),
	);
});

it("lets the user retry when an editor chunk fails to load and clears the error", async ({
	onTestFinished,
}) => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const realModule = await codeEditor.load();
	let loaded: typeof realModule | null = null;
	const listeners = new Set<() => void>();
	let attempts = 0;
	vi.spyOn(codeEditor, "get").mockImplementation(() => loaded);
	vi.spyOn(codeEditor, "subscribe").mockImplementation((listener) => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	});
	vi.spyOn(codeEditor, "load").mockImplementation(async () => {
		if (loaded) return loaded;
		attempts += 1;
		if (attempts === 1) throw new Error("ChunkLoadError");
		loaded = realModule;
		for (const listener of listeners) listener();
		return realModule;
	});

	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	onTestFinished(() => act(() => root.unmount()));

	await act(async () => {
		root.render(<LocalPage />);
	});
	const input = document.querySelector("input");
	if (!input) throw new Error("Missing picker");
	Object.defineProperty(input, "files", {
		configurable: true,
		value: [new File(["Hello local\n"], "note.md")],
	});
	await act(async () => {
		input.dispatchEvent(new Event("change", { bubbles: true }));
	});

	await vi.waitFor(() => expect(button("Try again")).toBeTruthy());
	expect(attempts).toBe(1);
	expect(document.querySelector('[role="alert"]')?.textContent).toContain(
		"Could not load the editor.",
	);

	await act(async () => {
		button("Try again").click();
	});

	await vi.waitFor(() =>
		expect(view().state.doc.toString()).toBe("Hello local\n"),
	);
	expect(attempts).toBe(2);
	expect(document.querySelector('[role="alert"]')).toBeNull();
});
