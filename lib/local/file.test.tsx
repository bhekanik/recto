import { redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import LocalPage from "@/app/local/page";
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
	const confirm = vi.fn(() => false);
	vi.stubGlobal("confirm", confirm);
	choose();
	await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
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
