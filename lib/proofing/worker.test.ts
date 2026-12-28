import { slimBinaryInlined } from "harper.js/slimBinaryInlined";
import { afterEach, expect, it, vi } from "vitest";

import type { CheckOptions } from "./types";
import type { CheckRequest, CheckResponse } from "./worker";

vi.mock("harper.js/slimBinary", () => ({ slimBinary: slimBinaryInlined }));

const OPTIONS: CheckOptions = {
	correctness: true,
	style: null,
	variety: "british",
	audience: "general",
	dictionary: [],
	checksOff: [],
};

afterEach(() => {
	vi.unstubAllGlobals();
});

it("checks two panes at once in different varieties of English", async () => {
	const answers: CheckResponse[] = [];
	const worker = {
		onmessage: async (_event: { data: CheckRequest }) => {},
		postMessage: (answer: CheckResponse) => answers.push(answer),
	};
	vi.stubGlobal("self", worker);
	vi.stubGlobal("WebAssembly", {
		...Object.fromEntries(
			Object.getOwnPropertyNames(WebAssembly).map((name) => [
				name,
				Reflect.get(WebAssembly, name),
			]),
		),
		instantiateStreaming: undefined,
	});
	await import("./worker");

	await Promise.all(
		(["british", "canadian", "american"] as const).map((variety, id) =>
			worker.onmessage({
				data: {
					id,
					markdown: "One teh here.",
					options: { ...OPTIONS, variety },
				},
			}),
		),
	);

	const finals = answers.flatMap((answer) =>
		answer.type === "result" && answer.final ? [answer.result] : [],
	);
	expect(finals.map(({ engine }) => engine)).toEqual([
		"ready",
		"ready",
		"ready",
	]);
	for (const { issues } of finals)
		expect(issues.map(({ text }) => text)).toEqual(["teh"]);

	answers.length = 0;
	await worker.onmessage({
		data: {
			id: 99,
			markdown: "Bonjour tout le monde, comment allez-vous.\n",
			options: { ...OPTIONS, variety: "american", isOtherLanguage: true },
		},
	});
	expect(answers).toHaveLength(1);
	expect(answers[0]).toMatchObject({
		type: "result",
		id: 99,
		final: true,
		result: { engine: "not-english", issues: [] },
	});
}, 60_000);
