import { expect, it } from "vitest";

import { nodeLabel } from "./diff";
import { isSuggestionOrigin, ownerOrigin } from "./origin";

it("never gives an edit an origin that any app reads as a suggestion", () => {
	for (const origin of ["review:ada", "ai:review:", "ai:review: shorter"]) {
		expect(ownerOrigin(origin)).not.toMatch(/^(ai:)?review:/);
	}
	const origin = ownerOrigin("ai:review:grammar");
	expect(isSuggestionOrigin(origin)).toBe(false);
	expect(origin.startsWith("ai:review:")).toBe(false);
	expect(nodeLabel("", "parent", origin)).toBe("Assist: review:grammar");
	expect(ownerOrigin("ai:Tighten")).toBe("ai:Tighten");
	expect(ownerOrigin("server-1")).toBe("server-1");
});
