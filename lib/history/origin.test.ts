import { expect, it } from "vitest";

import { nodeLabel } from "./diff";
import { isSuggestionOrigin, rewriteOrigin } from "./origin";

it("never gives a rewrite the origin of a suggestion", () => {
	const origin = rewriteOrigin("review:grammar");
	expect(isSuggestionOrigin(origin)).toBe(false);
	expect(origin.startsWith("ai:review:")).toBe(false);
	expect(nodeLabel("", "parent", origin)).toBe("Assist: review:grammar");
	expect(rewriteOrigin("Tighten")).toBe("ai:Tighten");
});
