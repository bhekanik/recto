import { describe, expect, it } from "vitest";
import inventory from "../../docs/quality/commands.json";
import { SYNCED_KEYS } from "../studio/settings-schema";
import { ACTIONS } from "./actions";

describe("Mac and web command coverage", () => {
	it("shares the same account preferences", () => {
		expect([...SYNCED_KEYS].sort()).toEqual(inventory.synced);
	});

	it("includes every shared action and accounts for web-specific commands", () => {
		const registered = ACTIONS.map(({ id }) => id).sort();
		expect(registered).toEqual([...inventory.shared, ...inventory.web].sort());
		expect(registered).toEqual([...new Set(registered)]);
		expect(
			inventory.mac.filter((id) => registered.some((item) => item === id)),
		).toEqual([]);
	});
});
