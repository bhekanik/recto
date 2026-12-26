import { describe, expect, it } from "vitest";

import { latestDocumentId } from "./latest-document";

describe("the document to open on a new device", () => {
	it("is the one written most recently", () => {
		expect(
			latestDocumentId([
				{ _id: "old", updatedAt: 1 },
				{ _id: "new", updatedAt: 3 },
				{ _id: "mid", updatedAt: 2 },
			]),
		).toBe("new");
	});

	it("skips a document the server has not created yet", () => {
		expect(
			latestDocumentId([
				{ _id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", updatedAt: 9 },
				{ _id: "real", updatedAt: 1 },
			]),
		).toBe("real");
	});

	it("is nothing when there are none", () => {
		expect(latestDocumentId(undefined)).toBeNull();
		expect(latestDocumentId([])).toBeNull();
	});
});
