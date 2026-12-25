import { afterEach, describe, expect, it } from "vitest";

import {
	askConfirm,
	askLink,
	askText,
	connectAskHost,
	type PendingQuestion,
} from "./ask";

const NAME = { title: "Name", label: "Name", initial: "", confirm: "Save" };

describe("in-app questions", () => {
	let disconnect = () => {};
	let shown: PendingQuestion | null = null;
	const connect = () => {
		disconnect = connectAskHost((pending) => {
			shown = pending;
		});
	};
	afterEach(() => {
		disconnect();
		shown = null;
	});

	it("answers with the text and closes", async () => {
		connect();
		const answer = askText(NAME);
		shown?.answer("Draft one");
		expect(await answer).toBe("Draft one");
		expect(shown).toBeNull();
	});

	it("reads a dismissed question as no answer", async () => {
		connect();
		const text = askText(NAME);
		shown?.answer(null);
		expect(await text).toBeNull();
		const confirm = askConfirm({ title: "T", description: "D", confirm: "Go" });
		shown?.answer(null);
		expect(await confirm).toBe(false);
	});

	it("dismisses the first question when a second is asked", async () => {
		connect();
		const first = askText(NAME);
		const second = askText(NAME);
		expect(await first).toBeNull();
		shown?.answer("two");
		expect(await second).toBe("two");
	});

	it("never hangs without a host", async () => {
		expect(await askText(NAME)).toBeNull();
	});

	it("treats an untouched link field as no link", async () => {
		connect();
		const empty = askLink();
		shown?.answer("https://");
		expect(await empty).toBeNull();
		const filled = askLink();
		shown?.answer(" https://example.com ");
		expect(await filled).toBe("https://example.com");
	});
});
