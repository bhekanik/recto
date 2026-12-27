import "core-js/actual/url";
import "fast-text-encoding";
import { fromByteArray } from "base64-js";
import { renderDocx } from "../../lib/export/docx-render";

async function render(markdown: string, title: string) {
	const bytes = await renderDocx(markdown, title);
	return fromByteArray(new Uint8Array(bytes));
}

function exportWord(markdown: string, title: string) {
	const result: { data?: string; error?: string } = {};
	const done = render(markdown, title).then(
		(data) => {
			result.data = data;
		},
		(error) => {
			result.error = String(error);
		},
	);
	return Object.assign(result, { done });
}

Object.assign(globalThis, { exportWord });
