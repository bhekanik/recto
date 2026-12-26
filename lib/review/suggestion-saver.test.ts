import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";

import { applyPatch } from "@/lib/history/patch";
import {
	type SuggestionNode,
	SuggestionSaver,
	type SuggestionSaveState,
} from "./suggestion-saver";

function setup() {
	const calls: {
		node: SuggestionNode;
		resolve: () => void;
		reject: (error: Error) => void;
	}[] = [];
	const states: SuggestionSaveState[] = [];
	const saver = new SuggestionSaver({
		savedNodeId: "owner-node",
		savedMarkdown: "Owner text.",
		send: (node) =>
			new Promise((resolve, reject) => {
				calls.push({
					node,
					resolve: () => resolve({ nodeId: node.nodeId }),
					reject,
				});
			}),
		onChange: (state) => states.push(state),
	});
	const answer = async (index: number, error?: Error) => {
		if (error) calls[index]?.reject(error);
		else calls[index]?.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	};
	return { saver, calls, states, answer };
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
});
