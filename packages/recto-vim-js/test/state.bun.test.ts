import { expect, jest, test } from "bun:test";

import { loadBundle, parseKeys, type RectoVimApi, TestHost } from "./harness";

const api: RectoVimApi = await loadBundle(
	`${import.meta.dir}/../dist/recto-vim.js`,
);

function press(keys: string, host: TestHost) {
	for (const { key, mods } of parseKeys(keys)) {
		host.beginKey();
		host.endKey(JSON.parse(api.handleKey(key, mods)));
	}
}

/**
 * `saveState`/`restoreState` is the persistence hook the native client uses to
 * carry registers and marks across a relaunch. It has to survive a *fresh
 * session*, which is what makes it worth testing here rather than trusting the
 * round trip inside one.
 */
test("named registers survive a new session", () => {
	const first = new TestHost(api);
	api.init("alpha\nbeta\n", first);
	api.setCursor(0, 0);
	press('"ayy', first);
	const saved = api.saveState();

	const second = new TestHost(api);
	api.init("gamma\n", second);
	api.setCursor(0, 0);
	api.restoreState(saved);
	press('"ap', second);

	expect(api.getText()).toBe("gamma\nalpha\n");
});

test("marks survive a new session over the same text", () => {
	const first = new TestHost(api);
	api.init("one\ntwo\nthree\n", first);
	api.setCursor(2, 0);
	press("ma", first);
	const saved = api.saveState();

	const second = new TestHost(api);
	api.init("one\ntwo\nthree\n", second);
	api.setCursor(0, 0);
	api.restoreState(saved);
	press("`ax", second);

	expect(api.getText()).toBe("one\ntwo\nhree\n");
});

test("restoring nothing is not an error", () => {
	const host = new TestHost(api);
	api.init("one\n", host);
	api.restoreState("");
	api.restoreState("{}");
	expect(api.getText()).toBe("one\n");
});

test("marks are per session, registers are per context", () => {
	// Vim's registers are global by design, and the core keeps them on a
	// module-level `vimGlobalState` that `RectoVim.init` does not reset. So two
	// documents sharing one JSContext share their registers — which is what vim
	// does — while marks belong to the buffer and start empty.
	const host = new TestHost(api);
	api.init("one\n", host);
	api.setCursor(0, 0);
	press('"zyy', host);

	const other = new TestHost(api);
	api.init("two\n", other);
	const state = JSON.parse(api.saveState());
	expect(state.marks).toEqual({});
	expect(state.registers.z.text).toBe("one\n");
});

test("clearing leaves nothing to paste, repeat, search for, jump to or save", () => {
	const text = "secret one\nsecret two\n";
	const host = new TestHost(api);
	api.init(text, host);
	api.setCursor(0, 0);
	press('"ayymaxqqxq/secret<CR>', host);
	expect(api.saveState()).toContain("secret");

	api.clearState();
	expect(JSON.parse(api.saveState())).toEqual({ registers: {}, marks: {} });
	expect(JSON.parse(api.getState()).search).toBeNull();

	const before = api.getText();
	for (const keys of [".", "p", '"ap', '"1p', '"-p', '"/p', '".p', "@q", "n"]) {
		press(`${keys}<Esc>`, host);
	}
	api.setCursor(1, 0);
	const { selections } = JSON.parse(api.getState());
	press("`a", host);
	expect(JSON.parse(api.getState()).selections).toEqual(selections);
	expect(api.getText()).toBe(before);

	api.setCursor(0, 0);
	press("yyp", host);
	expect(api.getText().split("\n")).toHaveLength(4);
});

test.each([
	["a search prompt", "/secret"],
	["an ex prompt", ":s/secret/LEAK/"],
	["insert mode", "i"],
	["a counted insert", "3ix"],
	["replace mode", "R"],
	["visual mode", "vll"],
	["a waiting operator", '"a2d'],
	["a failed search's message", "/absent<CR>"],
	["a replace that asks first", ":%s/secret/LEAK/gc<CR>"],
])("clearing ends %s", (_, keys) => {
	const host = new TestHost(api);
	api.init("secret one\nsecret two\n", host);
	api.setCursor(0, 0);
	press(keys, host);
	const before = api.getText();

	const cleared = JSON.parse(api.clearState());
	expect(cleared.mode).toBe("normal");
	const state = JSON.parse(api.getState());
	expect(state.mode).toBe("normal");
	expect(state.prompt).toBeNull();
	expect(state.selections[0].anchor).toBe(state.selections[0].head);
	expect(cleared.status ?? "").toBe("");
	expect(cleared.notification ?? null).toBeNull();

	press("<CR><Esc>", host);
	expect(api.getText()).toBe(before);
	expect(JSON.parse(api.saveState())).toEqual({ registers: {}, marks: {} });
	press("ix<Esc>", host);
	expect(api.getText()).toHaveLength(before.length + 1);
});

test("a search that was still being typed does not come back after clearing", () => {
	jest.useFakeTimers();
	const host = new TestHost(api);
	api.init("secret one\nsecret two\n", host);
	press("/secret<CR>", host);
	api.clearState();
	jest.advanceTimersByTime(60);
	jest.useRealTimers();
	expect(JSON.parse(api.handleKey("j", 0)).search ?? null).toBeNull();
});

test("clearing leaves no selection for gv and no last insert for gi", () => {
	const host = new TestHost(api);
	api.init("secret one\nsecret two\n", host);
	api.setCursor(1, 2);
	press("ix<Esc>vll<Esc>", host);
	api.clearState();
	api.setCursor(0, 3);
	press("gv", host);
	expect(JSON.parse(api.getState()).mode).toBe("normal");
	press("gi", host);
	expect(JSON.parse(api.getState()).selections[0].head).toBe(0);
});
