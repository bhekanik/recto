import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

import { isWritingKey, useQuietChrome } from "./use-quiet-chrome";

function keyIn(target: Element, init: KeyboardEventInit = {}): KeyboardEvent {
	const event = new KeyboardEvent("keydown", { key: "a", ...init });
	Object.defineProperty(event, "target", { value: target });
	return event;
}

describe("isWritingKey", () => {
	const editor = document.createElement("div");
	editor.className = "ProseMirror";
	const paragraph = document.createElement("p");
	editor.append(paragraph);
	const source = document.createElement("div");
	source.className = "cm-content";

	it("counts plain keys in either editor as writing", () => {
		expect(isWritingKey(keyIn(paragraph))).toBe(true);
		expect(isWritingKey(keyIn(source, { key: "Enter" }))).toBe(true);
		expect(isWritingKey(keyIn(source, { key: "B", shiftKey: true }))).toBe(
			true,
		);
	});

	it("leaves the chrome alone for chords, so ⌘K finds it where it was", () => {
		expect(isWritingKey(keyIn(paragraph, { key: "k", metaKey: true }))).toBe(
			false,
		);
		expect(
			isWritingKey(
				keyIn(paragraph, { key: "B", ctrlKey: true, shiftKey: true }),
			),
		).toBe(false);
	});

	it("ignores typing outside the editors", () => {
		expect(isWritingKey(keyIn(document.createElement("input")))).toBe(false);
	});
});

describe("useQuietChrome", () => {
	it("shows the bars again when Tab moves the focus out of the editor", () => {
		function Bars() {
			return createElement(
				"button",
				{ type: "button", "data-quiet": useQuietChrome(true) },
				"Share",
			);
		}
		const editor = document.createElement("div");
		editor.className = "ProseMirror";
		const container = document.createElement("div");
		document.body.append(editor, container);
		const root = createRoot(container);
		act(() => root.render(createElement(Bars)));
		const button = container.querySelector("button");

		act(() => {
			editor.dispatchEvent(
				new KeyboardEvent("keydown", { key: "a", bubbles: true }),
			);
		});
		expect(button?.dataset.quiet).toBe("true");
		act(() => button?.focus());
		expect(button?.dataset.quiet).toBe("false");

		act(() => root.unmount());
		editor.remove();
		container.remove();
	});
});
