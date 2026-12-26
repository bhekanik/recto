import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";

import { applyPatch } from "@/lib/history/patch";
import {
	type SuggestionNode,
	SuggestionSaver,
	type SuggestionSaveState,
} from "./suggestion-saver";

function setup(branchMarkdown = "Owner text.") {
	const calls: {
		node: SuggestionNode;
		resolve: () => void;
		reject: (error: Error) => void;
	}[] = [];
	const states: SuggestionSaveState[] = [];
	const sentAt: string[][] = [];
	const saver = new SuggestionSaver({
		parentNodeId: "owner-node",
		parentMarkdown: "Owner text.",
		branchMarkdown,
		send: (node) =>
			new Promise((resolve, reject) => {
				calls.push({
					node,
					resolve: () => resolve({ nodeId: node.nodeId }),
					reject,
				});
			}),
		onChange: (state) => {
			states.push(state);
			sentAt.push(saver.base.sent?.map(({ nodeId }) => nodeId) ?? []);
		},
	});
	const answer = async (index: number, error?: Error) => {
		if (error) calls[index]?.reject(error);
		else calls[index]?.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	};
	return { saver, calls, states, sentAt, answer };
}

describe("SuggestionSaver", () => {
	it("sends the newest text after the one in flight, each on the last saved node", async () => {
		const { saver, calls, states, answer } = setup();
		saver.save("Owner text. One.", null);
		saver.save("Owner text. One. Two.", null);
		saver.save("Owner text. One. Two. Three.", null);
		expect(calls).toHaveLength(1);
		expect(states.at(-1)?.isPending).toBe(true);

		await answer(0);
		expect(calls).toHaveLength(2);
		const [first, second] = calls.map((call) => call.node);
		expect(first?.parentNodeId).toBe("owner-node");
		expect(second?.parentNodeId).toBe(first?.nodeId);
		expect(
			applyPatch(
				applyPatch("Owner text.", first?.patch ?? ""),
				second?.patch ?? "",
			),
		).toBe("Owner text. One. Two. Three.");

		await answer(1);
		expect(states.at(-1)).toEqual({ isPending: false, failure: null });
	});

	it("sends the owner's own text when that withdraws an earlier suggestion", async () => {
		const { saver, calls, states, answer } = setup("Suggested text.");
		saver.save("Owner text.", null);
		await answer(0);
		expect(applyPatch("Owner text.", calls[0]?.node.patch ?? "")).toBe(
			"Owner text.",
		);
		expect(states.at(-1)).toEqual({ isPending: false, failure: null });
	});

	it("tries again with the same node, so a save that did land is not repeated", async () => {
		const { saver, calls, answer } = setup();
		saver.save("Owner text. One.", null);
		await answer(0, new Error("no answer"));
		saver.retry();
		expect(calls[1]?.node).toEqual(calls[0]?.node);
	});

	it("takes words back from the server when their save got no answer before the undo", async () => {
		for (const isInFlight of [true, false]) {
			const { saver, calls, states, answer } = setup();
			saver.save("Owner text. One.", null);
			if (isInFlight) saver.save("Owner text.", null);
			await answer(0, new Error("no answer"));
			if (!isInFlight) saver.save("Owner text.", null);
			expect(states.at(-1)?.isPending).toBe(true);
			expect(saver.hasUnsavedText).toBe(true);
			expect(saver.base.sent).toBeDefined();
			expect(applyPatch("Owner text.", calls[1]?.node.patch ?? "")).toBe(
				"Owner text.",
			);
			expect(calls[1]?.node.nodeId).not.toBe(calls[0]?.node.nodeId);
			await answer(1);
			expect(calls).toHaveLength(2);
			expect(states.at(-1)).toEqual({ isPending: false, failure: null });
		}
	});

	it("names every save that got no answer, until one does", async () => {
		const { saver, calls, answer } = setup();
		const texts = ["Owner text. One.", "Owner text.", "Owner text. Two."];
		for (const [index, text] of texts.entries()) {
			saver.save(text, null);
			await answer(index, new Error("no answer"));
		}
		const sent = saver.base.sent ?? [];
		expect(sent.map(({ nodeId }) => nodeId)).toEqual(
			calls.map(({ node }) => node.nodeId),
		);
		expect(sent.map(({ patch }) => applyPatch("Owner text.", patch))).toEqual(
			texts,
		);

		saver.retry();
		await answer(3);
		expect(calls[3]?.node).toEqual(calls[2]?.node);
		expect(saver.base.sent).toBeUndefined();
	});

	it("names a save before it leaves, so a crash after it cannot hide it", async () => {
		const { saver, calls, sentAt } = setup();
		saver.save("Owner text. One.", null);
		expect(sentAt.at(-1)).toEqual([calls[0]?.node.nodeId]);
	});

	it("still takes them back when a later text is refused", async () => {
		const { saver, calls, answer } = setup();
		saver.save("Owner text. One.", null);
		await answer(0, new Error("no answer"));
		saver.save("Owner text. Too long.", null);
		expect(saver.base.sent?.[0]?.nodeId).toBe(calls[0]?.node.nodeId);
		await answer(
			1,
			new ConvexError({ code: "too_large", message: "Too long." }),
		);
		saver.save("Owner text.", null);
		expect(calls).toHaveLength(3);
	});

	it("reports a failed save, and saves the whole text on the next edit", async () => {
		const { saver, calls, states, answer } = setup();
		saver.save("Owner text. One.", null);
		await answer(
			0,
			new ConvexError({ code: "too_large", message: "Too long." }),
		);
		expect(states.at(-1)).toMatchObject({
			isPending: true,
			failure: { message: "Too long.", terminal: true },
		});

		saver.save("Owner text. Two.", null);
		expect(states.at(-1)?.failure).not.toBeNull();
		await answer(1);
		expect(calls[1]?.node.parentNodeId).toBe("owner-node");
		expect(applyPatch("Owner text.", calls[1]?.node.patch ?? "")).toBe(
			"Owner text. Two.",
		);
		expect(states.at(-1)).toEqual({ isPending: false, failure: null });
	});

	it("goes on with the newer text when the text in flight is refused", async () => {
		const { saver, calls, states, answer } = setup();
		const refused = new ConvexError({
			code: "too_large",
			message: "Too long.",
		});
		saver.save("Owner text. Too long.", null);
		saver.save("Owner text. Short.", null);
		await answer(0, refused);
		expect(applyPatch("Owner text.", calls[1]?.node.patch ?? "")).toBe(
			"Owner text. Short.",
		);

		saver.save("Owner text.", null);
		await answer(1, refused);
		expect(calls).toHaveLength(2);
		expect(states.at(-1)).toEqual({ isPending: false, failure: null });
	});
});
