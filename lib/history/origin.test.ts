import { expect, it } from "vitest";

import { nodeLabel } from "./diff";
import { isSuggestionOrigin, ownerOrigin } from "./origin";

it("never gives a rewrite the origin of a suggestion", () => {
	const origin = ownerOrigin("ai:review:grammar");
	expect(isSuggestionOrigin(origin)).toBe(false);
	expect(origin.startsWith("ai:review:")).toBe(false);
	expect(nodeLabel("", "parent", origin)).toBe("Assist: review:grammar");
	expect(ownerOrigin("ai:Tighten")).toBe("ai:Tighten");
});
