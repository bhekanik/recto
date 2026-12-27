import { afterEach, beforeEach, expect, it } from "vitest";

import { takeFocusWhenFree } from "./take-focus";

let field: HTMLElement;
let draft: HTMLElement;

function addInput(parent: HTMLElement): HTMLElement {
	return parent.appendChild(document.createElement("input"));
}

function openDialog(role = "dialog") {
	const dialog = document.body.appendChild(document.createElement("div"));
	dialog.setAttribute("role", role);
	const input = addInput(dialog);
	return { dialog, input };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	draft = addInput(document.body);
	field = addInput(document.body);
	draft.focus();
});
afterEach(() => document.body.replaceChildren());

it("takes the focus at once when no dialog is open", () => {
	takeFocusWhenFree(field);

	expect(document.activeElement).toBe(field);
});

it.each([
	"dialog",
	"alertdialog",
])("leaves the focus in an open %s and takes it when the dialog has gone", async (role) => {
	const { dialog, input } = openDialog(role);
	input.focus();
	takeFocusWhenFree(field);
	await settle();
	expect(document.activeElement).toBe(input);

	dialog.remove();
	await settle();

	expect(document.activeElement).toBe(field);
});

it("does not take the focus from the draft after the dialog has gone", async () => {
	const { dialog, input } = openDialog();
	input.focus();
	takeFocusWhenFree(field);
	await settle();
	draft.focus();
	dialog.remove();
	await settle();

	expect(document.activeElement).toBe(draft);
});

it("does nothing after it is stopped", async () => {
	const { dialog, input } = openDialog();
	input.focus();
	takeFocusWhenFree(field)();
	await settle();
	dialog.remove();
	await settle();

	expect(document.activeElement).toBe(document.body);
});

it("takes the focus from a dialog that closes at the same time and gives the focus back", async () => {
	const { dialog, input } = openDialog();
	input.focus();
	takeFocusWhenFree(field);
	dialog.setAttribute("data-closed", "");
	queueMicrotask(() => draft.focus());
	await settle();

	expect(document.activeElement).toBe(field);
});

it("ignores a popover that does not have the focus", () => {
	const { dialog } = openDialog();
	dialog.dataset.slot = "popover-content";
	takeFocusWhenFree(field);

	expect(document.activeElement).toBe(field);
});

it("stops waiting when the focus goes back to the draft, even if the draft loses it before the dialog has gone", async () => {
	const { dialog, input } = openDialog();
	input.focus();
	takeFocusWhenFree(field);
	await settle();
	draft.focus();
	dialog.setAttribute("data-closed", "");
	await settle();
	draft.blur();
	await settle();
	dialog.remove();
	await settle();

	expect(document.activeElement).toBe(document.body);
});

it("takes the focus as soon as the dialog starts to close, not after a click during its exit", async () => {
	const { dialog, input } = openDialog();
	input.focus();
	takeFocusWhenFree(field);
	await settle();
	dialog.setAttribute("data-closed", "");
	await settle();
	expect(document.activeElement).toBe(field);

	field.blur();
	dialog.remove();
	await settle();

	expect(document.activeElement).toBe(document.body);
});

it("does not wait for a popover that did not block it", async () => {
	const { dialog, input } = openDialog();
	const { dialog: popover } = openDialog();
	popover.dataset.slot = "popover-content";
	input.focus();
	takeFocusWhenFree(field);
	await settle();
	dialog.remove();
	await settle();

	expect(document.activeElement).toBe(field);
});

it("waits for the dialog that opens after the first one", async () => {
	const first = openDialog();
	first.input.focus();
	takeFocusWhenFree(field);
	await settle();
	const second = openDialog("alertdialog");
	first.dialog.remove();
	await settle();
	expect(document.activeElement).toBe(document.body);

	second.dialog.remove();
	await settle();

	expect(document.activeElement).toBe(field);
});

it("does not wait again after the draft had the focus while the dialog was open", async () => {
	const { dialog, input } = openDialog();
	input.focus();
	takeFocusWhenFree(field);
	await settle();
	draft.focus();
	draft.blur();
	dialog.remove();
	await settle();

	expect(document.activeElement).toBe(document.body);
});
