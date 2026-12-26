import { history } from "@codemirror/commands";
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { type CodeMirror, getCM, Vim, vim } from "@replit/codemirror-vim";
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import suite from "@/packages/recto-vim-js/fixtures/keystroke-suite.json";
import { parseKeys } from "@/packages/recto-vim-js/test/harness";
import {
	cutIn,
	lostIn,
	plain,
	plainCase,
	randomCases,
	visualCases,
} from "@/packages/recto-vim-js/test/random-characters";
import type { CodeMirrorEditorHandle } from "./editor";

type Editor = { view: EditorView; cm: CodeMirror };

const PLAIN_TEXTS = [
	"abcd\nefgh\nijkl",
	"\tabcd\n\tefgh",
	"one two, three\n\nfour",
];
const PLAIN_COMMANDS = [
	..."x 2x X s<Esc> r- 2r- 9r- r<CR> ~ 2~ D C<Esc> J p P ylp yl2p yl2lp".split(
		" ",
	),
	..."yyp yyP y2lllp yj2p yl3P vlyp vjyp <C-v>+yp <C-v>+ylp vlyvp".split(" "),
	..."vd vlhd vr- vjr- vlr-x v~ Vr- VjJ v$d vy$p".split(" "),
	..."<C-v>+r- <C-v>lr- <C-v>+lr- <C-v>+hr- <C-v>+r-+x <C-v>+d".split(" "),
	..."<C-v>+IQ<Esc> <C-v>+AQ<Esc> <C-v>+~ <C-v>+r-l. <C-v>+r-ll.".split(" "),
	..."dw 2dw db cwQ<Esc> ciwQ<Esc> daw yiwP dfc dtc gUw g~w guu .".split(" "),
	..."iQ<Esc> aQ<Esc> AQ<Esc> IQ<Esc> 3IQ<Esc> oQ<Esc> OQ<Esc> x. x3.".split(
		" ",
	),
	..."R12<Esc> h l 3l w e b 0 $ ^ fc Fa j k G gg xu <C-a> qaxq@a max`ax".split(
		" ",
	),
	..."/[aeo]<CR>x ?[aeo]<CR>x :s/./X/<CR> :s/./X/g<CR> :%s/x*/-/g<CR>".split(
		" ",
	),
	..."/[aeo]<CR>nx :%s/[a-f]/<&>/g<CR> :%s/(.)(.)/$2$1/g<CR>".split(" "),
	..."/[aeo]<CR>Nx :%s/$/;/<CR> :%s/d\\n/+/<CR> :%s/a/aa/g<CR>x".split(" "),
	":%s/^/> /<CR>",
];

function runInCodeMirror(
	doc: string,
	[line, ch]: readonly [number, number],
	keys: string,
	hasRows = true,
) {
	const parent = document.body.appendChild(document.createElement("div"));
	const view = new EditorView({
		doc,
		extensions: [
			vim(),
			history(),
			EditorState.allowMultipleSelections.of(hasRows),
		],
		parent,
	});
	const cm = getCM(view);
	if (!cm) throw new Error("Vim is off");
	Vim.getRegisterController().unnamedRegister.setText("");
	cm.setCursor(line, ch);
	try {
		press({ view, cm }, keys);
	} catch (error) {
		const isPasteAtTheEnd = keys.endsWith("p") && error instanceof RangeError;
		if (!isPasteAtTheEnd) throw error;
	}
	const { visualMode, visualBlock, insertMode } = cm.state.vim ?? {};
	const places = cm
		.listSelections()
		.map(({ anchor: a, head }) => [a.line, a.ch, head.line, head.ch]);
	const text = cm.getValue();
	view.destroy();
	parent.remove();
	return {
		text,
		places,
		modes: [visualMode, visualBlock, insertMode].map(Boolean),
	};
}

const plainResults = () =>
	PLAIN_TEXTS.flatMap((doc) =>
		[0, 1, 3].flatMap((column) =>
			PLAIN_COMMANDS.map((keys) =>
				JSON.stringify({
					start: [doc, column, keys],
					...runInCodeMirror(doc, [0, column], keys),
				}),
			),
		),
	);

Vim.suppressErrorLogging = true;
const RANDOM = [true, false].flatMap((hasRows) =>
	[1, 2, 3].flatMap((seed) =>
		[...randomCases(seed, 400), ...visualCases(seed, 400)].map((one) => {
			const { text, cursor, keys } = one;
			const letters = plainCase(text, cursor);
			return {
				...one,
				hasRows,
				unchanged: runInCodeMirror(text, cursor, keys, hasRows).text,
				theirs: runInCodeMirror(letters.text, letters.cursor, keys, hasRows)
					.text,
			};
		}),
	),
);
const upstream = plainResults();
const { CodeMirrorEditor } = await import("./editor");

let close = () => {};
afterEach(() => close());

it("treats plain text as upstream does", () => {
	expect(plainResults()).toEqual(upstream);
});

it("counts whole characters or does what upstream does, and loses no text", () => {
	for (const one of RANDOM) {
		const { text, cursor, keys, rule, hasRows, unchanged, theirs } = one;
		const ours = runInCodeMirror(text, cursor, keys, hasRows).text;
		if (ours === unchanged) continue;
		const where = JSON.stringify({ text, cursor, keys, hasRows, ours });
		expect(cutIn(ours), where).toEqual([]);
		if (rule === "same") expect(plain(ours), where).toBe(theirs);
		if (rule === "added") expect(lostIn(text, ours, text), where).toEqual([]);
		if (rule === "kept")
			expect(lostIn(text, ours, unchanged), where).toEqual([]);
	}
});

async function open(text: string): Promise<Editor> {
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

function allowRows({ view }: Editor) {
	const rows = EditorState.allowMultipleSelections.of(true);
	view.dispatch({ effects: StateEffect.appendConfig.of(rows) });
}

function press({ view, cm }: Editor, keys: string): string {
	const dispatch = (target: Element, key: string, keyCode: number) =>
		target.dispatchEvent(
			new KeyboardEvent("keydown", {
				key,
				keyCode,
				bubbles: true,
				cancelable: true,
			}),
		);
	for (const { key, mods } of parseKeys(keys)) {
		const prompt = view.dom.querySelector("input");
		if (prompt) {
			if (key !== "Enter") prompt.value += key;
			else dispatch(prompt, key, 13);
			continue;
		}
		const name = {
			Escape: "Esc",
			Backspace: "BS",
			Delete: "Del",
			Enter: "CR",
		}[key];
		const chord = mods & 1 ? `<C-${key}>` : key;
		if (Vim.handleKey(cm, name ? `<${name}>` : chord, "user")) continue;
		if (name === "BS") dispatch(view.contentDOM, key, 8);
		else if (cm.state.overwrite) cm.overWriteSelection(key);
		else if (cm.state.vim?.insertMode) cm.replaceSelection(key);
	}
	return cm.getValue().trimEnd();
}

const FAMILY = "👨‍👩‍👧‍👦";
const NEEDS_THE_APP = [
	"I repeats with a dot before a leading emoji",
	"emoji survives an undo round trip",
	"visual block d keeps a family that starts before the block",
	"visual block j o d keeps a family that starts before the block",
];

it.each([
	...suite.cases.filter(
		({ name, text }) => isWide(text) && !NEEDS_THE_APP.includes(name),
	),
	{
		name: "ex substitute of an emoji that is also a part of another",
		text: `${FAMILY}👩b`,
		cursor: [0, 0],
		keys: ":s/👩/X/<CR>",
		expectText: `${FAMILY}Xb`,
	},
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
	if (keys.startsWith("<C-v>+")) allowRows(editor);
	const [line = 0, ch = 0] = cursor;
	editor.cm.setCursor(line, ch);
	expect(press(editor, keys)).toBe(expectText.trimEnd());
	if (expectCursor) {
		const at = editor.cm.getCursor();
		expect([at.line, at.ch]).toEqual(expectCursor);
	}
});

it("leaves the caret on a whole character when a paste fails", async () => {
	const editor = await open(`a\n${FAMILY}`);
	editor.cm.setCursor(0, 0);
	press(editor, "<C-v>y");
	editor.cm.setCursor(1, 0);
	vi.spyOn(editor.cm, "setSelections").mockImplementationOnce(() => {
		throw new Error("no paste");
	});
	expect(() => press(editor, "p")).toThrow("no paste");
	expect(editor.cm.getCursor()).toMatchObject({ line: 1, ch: 0 });
});

it("replaces a whole character that the caret is inside, in Replace mode", async () => {
	const editor = await open("a\u1100\u1161b");
	press(editor, "R");
	editor.view.dispatch({ selection: { anchor: 2 } });
	expect(press(editor, "X")).toBe("aXb");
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
	..."yllp 2p <C-v>lr-".split(" "),
	...["s/./Q/", "s/./Q/g", "s/e/Q/", "s/[^b]*/-/"].map((ex) => `:${ex}`),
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
		press(editor, "<Esc><Esc>");
		editor.cm.setValue(text);
		const done: string[] = [];
		for (let step = 0; step < 6; step++) {
			const keys = pick(COMMANDS);
			done.push(keys);
			if (keys.startsWith(":")) {
				press(editor, `${keys}<CR>`);
				editor.view.contentDOM.blur();
			} else press(editor, keys);
			const now = editor.cm.getValue().trimEnd();
			const parts = [...segmenter.segment(now)].map(({ segment }) => segment);
			const cut = parts.filter((part) => !whole.has(part));
			expect(cut, JSON.stringify({ text, done, now })).toEqual([]);
		}
	}
});
