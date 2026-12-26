import { getCM, Vim } from "@replit/codemirror-vim";
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import suite from "@/packages/recto-vim-js/fixtures/keystroke-suite.json";
import { parseKeys } from "@/packages/recto-vim-js/test/harness";
import { CodeMirrorEditor, type CodeMirrorEditorHandle } from "./editor";

let close = () => {};
afterEach(() => close());

async function open(text: string) {
	Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
	const ref = createRef<CodeMirrorEditorHandle>();
	const root = createRoot(
		document.body.appendChild(document.createElement("div")),
	);
	act(() =>
		root.render(createElement(CodeMirrorEditor, { ref, vimEnabled: true })),
	);
	close = () => act(() => root.unmount());
	const view = await vi.waitFor(() => {
		const mounted = ref.current?.getCmView();
		if (!mounted) throw new Error("not mounted");
		return mounted;
	});
	ref.current?.seed(text);
	const cm = getCM(view);
	if (!cm) throw new Error("Vim is off");
	return { view, cm };
}

const isWide = (text: string) => /[^\p{ASCII}]/u.test(text);

async function press(
	{ view, cm }: Awaited<ReturnType<typeof open>>,
	keys: string,
) {
	for (const { key, mods } of parseKeys(keys)) {
		const name = { Escape: "Esc", Backspace: "BS", Enter: "CR" }[key];
		const chord = mods & 1 ? `<C-${key}>` : key;
		if (Vim.handleKey(cm, name ? `<${name}>` : chord, "user")) continue;
		if (name === "BS") {
			view.contentDOM.dispatchEvent(
				new KeyboardEvent("keydown", {
					key,
					keyCode: 8,
					bubbles: true,
					cancelable: true,
				}),
			);
		} else if (cm.state.overwrite) cm.overWriteSelection(key);
		else if (cm.state.vim?.insertMode) cm.replaceSelection(key);
	}
	return view.state.doc.toString().trimEnd();
}

const FAMILY = "👨‍👩‍👧‍👦";
const NEEDS_THE_APP = [
	"I repeats with a dot before a leading emoji",
	"emoji survives an undo round trip",
];

it.each([
	...suite.cases.filter(
		({ name, text }) => isWide(text) && !NEEDS_THE_APP.includes(name),
	),
	{
		name: "p on a family",
		text: `a${FAMILY}b`,
		cursor: [0, 1],
		keys: "ylp",
		expectText: `a${FAMILY}${FAMILY}b`,
	},
	{
		name: "P on a family",
		text: `a${FAMILY}b`,
		cursor: [0, 1],
		keys: "ylP",
		expectText: `a${FAMILY}${FAMILY}b`,
	},
	{
		name: "~ in visual mode",
		text: "ae\u0301b",
		cursor: [0, 1],
		keys: "v~",
		expectText: "aE\u0301b",
	},
	{
		name: "a dot after x",
		text: `${FAMILY}🇿🇦b`,
		cursor: [0, 0],
		keys: "x.",
		expectText: "b",
	},
])("$name", async ({ text, cursor, keys, expectText, expectCursor }) => {
	const editor = await open(text);
	const [line = 0, ch = 0] = cursor;
	editor.cm.setCursor(line, ch);
	expect(await press(editor, keys)).toBe(expectText.trimEnd());
	if (expectCursor) {
		const at = editor.cm.getCursor();
		expect([at.line, at.ch]).toEqual(expectCursor);
	}
});

const CHARACTERS = [
	FAMILY,
	"🇿🇦",
	"👍🏽",
	"e\u0301",
	"각",
	"🎩",
	"a",
	"b",
	" ",
	".",
];
const COMMANDS = [
	..."x X s<Esc> ~ r- 2r- 3x D C<Esc> p P ylp yl2p vd vld vlhd v$d vr- vy$p".split(
		" ",
	),
	..."RQ<Esc> R12<Esc> iQ<Esc> aQ<Esc> AQ<Esc> IQ<Esc>".split(" "),
	..."dw de db cwQ<Esc> ciwQ<Esc> daw dfa dta gUl g~e . h l w e b 0 $ fa Fb".split(
		" ",
	),
];

it.each([1, 2, 3, 4])("cuts no character in two (seed %i)", async (seed) => {
	let state = seed;
	const pick = <T>(from: readonly T[]): T => {
		state = (Math.imul(state, 1103515245) + 12345) >>> 0;
		return from[(state >>> 8) % from.length] as T;
	};
	const editor = await open("");
	const whole = new Set([...CHARACTERS, "\n", "E\u0301", ..."ABQq12-"]);
	const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
	for (let round = 0; round < 40; round++) {
		const text = Array.from({ length: 8 }, () => pick(CHARACTERS)).join("");
		await press(editor, "<Esc><Esc>");
		editor.cm.setValue(text);
		const done: string[] = [];
		for (let step = 0; step < 6; step++) {
			const keys = pick(COMMANDS);
			done.push(keys);
			const now = await press(editor, keys);
			const parts = [...segmenter.segment(now)].map(({ segment }) => segment);
			const cut = parts.filter((part) => !whole.has(part));
			expect(cut, JSON.stringify({ text, done, now })).toEqual([]);
		}
	}
});
