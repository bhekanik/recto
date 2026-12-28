import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { ArticlePreview } from "./index";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
	document.body.replaceChildren();
});

it("sets the normalized lang attribute from frontmatter on ArticlePreview", async () => {
	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);

	await act(async () => {
		root.render(
			createElement(ArticlePreview, {
				markdown: "---\ntitle: Notes\nlang: fr\n---\n\nBonjour.\n",
			}),
		);
	});
	expect(container.querySelector("article")?.getAttribute("lang")).toBe("fr");

	await act(async () => {
		root.render(
			createElement(ArticlePreview, {
				markdown: "---\ntitle: Notes\nlang: british\n---\n\nColour.\n",
			}),
		);
	});
	expect(container.querySelector("article")?.getAttribute("lang")).toBe(
		"en-GB",
	);

	await act(async () => {
		root.render(
			createElement(ArticlePreview, {
				markdown: "Plain draft without frontmatter.\n",
			}),
		);
	});
	expect(container.querySelector("article")?.getAttribute("lang")).toBeNull();

	for (const invalid of [
		"not a valid tag!!!",
		'fr" onload="alert(1)',
		"12345",
		"x",
	]) {
		await act(async () => {
			root.render(
				createElement(ArticlePreview, {
					markdown: `---\ntitle: Notes\nlang: ${JSON.stringify(invalid)}\n---\n\nBody.\n`,
				}),
			);
		});
		expect(container.querySelector("article")?.getAttribute("lang")).toBeNull();
	}

	await act(async () => root.unmount());
});
