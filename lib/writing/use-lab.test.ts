import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
	defaultValueCtx,
	Editor,
	editorViewCtx,
	preserveSourceCtx,
	remarkStringifyOptionsCtx,
	rootCtx,
} from "@milkdown/core";
import { $prose, getMarkdown } from "@milkdown/utils";
import { vim } from "@replit/codemirror-vim";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { codeMirrorFlagEditing } from "@/lib/editor/codemirror/flags";
import { createPreviewHandle, type EditorHandle } from "@/lib/editor/handle";
import { canonicalCommonmark } from "@/lib/editor/milkdown/commonmark";
import { flagPlugin, milkdownFlagEditing } from "@/lib/editor/milkdown/flags";
import { canonicalGfm } from "@/lib/editor/milkdown/gfm";
import { keepSourceOfEditedDocuments } from "@/lib/editor/milkdown/kept-source";
import {
	labPluginKey,
	metaphorFlagPlace,
	setLabMeta,
	writingPlugin,
} from "@/lib/editor/milkdown/writing-plugin";
import { LAB_MARKS_EVENT } from "@/lib/events";
import { CANONICAL_STRINGIFY } from "@/lib/markdown";
import { flagPlaceAfter } from "@/lib/markdown/flag-place";
import { findFlags } from "@/lib/markdown/flags";
import type { LabMarksDetail } from "./lab";

const runReview = vi.fn();
vi.mock("convex/react", () => ({
	useAction: () => runReview,
	useMutation: () => async () => ({ acknowledged: true }),
	useConvex: () => ({ query: async () => null }),
}));

const { useLab } = await import("./use-lab");

beforeEach(() => {
	// @ts-expect-error React's act environment flag is not in the DOM typings.
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

type Mode = "rich" | "raw" | "vim";
type Surface = {
	mode: Mode;
	handle: EditorHandle;
	read: () => string;
	type: (words: string, text: string) => void;
};

async function openRich(markdown: string): Promise<Surface> {
	const root = document.body.appendChild(document.createElement("div"));
	const editor = await Editor.make()
		.config((ctx) => {
			ctx.set(rootCtx, root);
			ctx.set(defaultValueCtx, markdown);
			ctx.set(preserveSourceCtx, true);
			ctx.update(remarkStringifyOptionsCtx, (options) => ({
				...options,
				...CANONICAL_STRINGIFY,
			}));
		})
		.use(canonicalCommonmark)
		.use(canonicalGfm)
		.use($prose(() => flagPlugin()))
		.use($prose(() => writingPlugin(labPluginKey, setLabMeta)))
		.create();
	keepSourceOfEditedDocuments(editor.ctx);
	const view = editor.ctx.get(editorViewCtx);
	window.addEventListener(LAB_MARKS_EVENT, (event) => {
		const { marks } = (event as CustomEvent<LabMarksDetail>).detail;
		view.dispatch(view.state.tr.setMeta(setLabMeta, marks));
	});
	const read = () => editor.action(getMarkdown()).trim();
	return {
		mode: "rich",
		read,
		handle: {
			...createPreviewHandle(read),
			readOnly: false,
			flags: milkdownFlagEditing(() => view),
			metaphor: {
				reveal() {},
				flagPlace: (mark) => metaphorFlagPlace(view.state.doc, mark),
			},
		},
		type(words, text) {
			let at = -1;
			view.state.doc.descendants((node, pos) => {
				const found = node.text?.indexOf(words) ?? -1;
				if (at === -1 && found !== -1) at = pos + found;
			});
			view.dispatch(view.state.tr.insertText(text, at, at + words.length));
		},
	};
}

function openCode(mode: Mode, doc: string): Surface {
	const view = new EditorView({
		state: EditorState.create({
			doc,
			extensions: mode === "vim" ? [vim()] : [],
		}),
		parent: document.body,
	});
	const read = () => view.state.doc.toString();
	return {
		mode,
		read,
		handle: {
			...createPreviewHandle(read),
			readOnly: false,
			flags: codeMirrorFlagEditing(() => view),
			metaphor: {
				reveal() {},
				flagPlace: (mark) => flagPlaceAfter(read(), mark),
			},
		},
		type(words, insert) {
			const from = read().indexOf(words);
			view.dispatch({ changes: { from, to: from + words.length, insert } });
		},
	};
}

const open = async (mode: Mode, text: string) =>
	mode === "rich" ? openRich(text) : openCode(mode, text);

function mountLab({ handle, mode }: Surface) {
	const lab: { current: ReturnType<typeof useLab> | null } = { current: null };
	const args = {
		registry: { getPrimaryHandle: () => handle },
		activeDocId: "document",
		activePaneId: "pane",
		activeMode: mode,
		enabled: true,
		headNodeId: "node",
		getController: () => ({
			getHeadNodeId: () => "node",
			flush() {},
			hasPendingWrites: false,
		}),
		alternatives: { keep: async () => {}, targets: null },
	} as unknown as Parameters<typeof useLab>[0];
	const Harness = () => {
		lab.current = useLab(args);
		return null;
	};
	act(() =>
		createRoot(document.createElement("div")).render(createElement(Harness)),
	);
	return () => {
		if (!lab.current) throw new Error("not mounted");
		return lab.current;
	};
}

async function findMetaphors(
	lab: ReturnType<typeof mountLab>,
	surface: Surface,
	found: readonly string[],
) {
	const text = surface.read();
	runReview.mockResolvedValueOnce({
		assessment: "",
		findings: found.map((phrase, group) => ({
			from: text.indexOf(phrase),
			to: text.indexOf(phrase) + phrase.length,
			reason: "",
			group,
			worn: false,
		})),
		opening: null,
		openings: [],
		dropped: 0,
	});
	await act(() => lab().startReview("metaphors"));
	act(() => lab().walkMetaphors());
}

const notes = (surface: Surface) =>
	findFlags(surface.read()).map(({ note }) => note);

const NOTE = "Rework the metaphor: pillar";
const TOKEN = `<!--flag: ${NOTE}-->`;
const MODES: Mode[] = ["rich", "raw", "vim"];
const REF = "\n\n[pillar]: https://a.b";
const REFERENCE = "\n\n[ref]: https://a.b";

const PLACES: [text: string, phrase: string, flagged: string, note?: string][] =
	[
		["A pillar. An anchor.", "pillar.", "A pillar.⚑ An anchor."],
		["A pillar. An anchor.", "pillar", "A pillar.⚑ An anchor."],
		["A pillar here. An anchor.", "pillar", "A pillar⚑ here. An anchor."],
		[
			'The "pillar" stays. An anchor.',
			'"pillar"',
			'The "pillar"⚑ stays. An anchor.',
		],
		[
			"He said “pillar.” An anchor.",
			"“pillar.”",
			"He said “pillar.”⚑ An anchor.",
		],
		["A **pillar**. An anchor.", "pillar", "A **pillar**.⚑ An anchor."],
		[
			"A **pillar** here. An anchor.",
			"pillar",
			"A **pillar**⚑ here. An anchor.",
		],
		[
			"A **pillar**ed wall. An anchor.",
			"pillar",
			"A **pillar**ed⚑ wall. An anchor.",
		],
		[
			"A [pillar](https://a.b). An anchor.",
			"pillar",
			"A [pillar](https://a.b).⚑ An anchor.",
		],
		[
			"A [pillar](https://a.b/c_(d)). An anchor.",
			"[pillar](https://a.b/c_(d)).",
			"A [pillar](https://a.b/c_(d)).⚑ An anchor.",
		],
		[
			'A [pillar](https://a.b "a title") here. An anchor.',
			"pillar",
			'A [pillar](https://a.b "a title")⚑ here. An anchor.',
		],
		[`A [pillar]. An anchor.${REF}`, "pillar", `A [pillar].⚑ An anchor.${REF}`],
		[
			`A [pillar][]. An anchor.${REF}`,
			"[pillar][].",
			`A [pillar][].⚑ An anchor.${REF}`,
		],
		[
			`A [pillar][ref]. An anchor.${REFERENCE}`,
			"[pillar][ref].",
			`A [pillar][ref].⚑ An anchor.${REFERENCE}`,
		],
		["A pillar—wave. An anchor.", "pillar", "A pillar⚑—wave. An anchor."],
		[
			"A pillar.Then more. An anchor.",
			"pillar",
			"A pillar⚑.Then more. An anchor.",
		],
		[
			"他是柱子。锚在这里。anchor",
			"柱子",
			"他是柱子⚑。锚在这里。anchor",
			"柱子",
		],
		[
			"| A | B |\n| - | - |\n| pillar | anchor |",
			"pillar",
			"| A | B |\n| - | - |\n| pillar⚑ | anchor |",
		],
		["- A pillar\n- An anchor", "pillar", "- A pillar⚑\n- An anchor"],
	];

const inRich = (text: string) =>
	text
		.replace(/\[(pillar[^\]]*)\](?:\[\w*\])?(?=[^(:])/, "[$1](https://a.b)")
		.replace(/\n\n\[.*\]: .*$/, "")
		.replace("c_(d)", "c_\\(d\\)");

describe.each(MODES)("in %s, a metaphor flag", (mode) => {
	it.each(
		PLACES,
	)("in %j on %j goes on and off", async (text, phrase, flagged, name = "pillar") => {
		const surface = await open(mode, text);
		const before = surface.read();
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, [phrase, "anchor"]);

		act(() => lab().decideMetaphor("rework"));
		const token = `<!--flag: Rework the metaphor: ${name}-->`;
		const spaced = (value: string) => value.replace(/[ -]+/g, " ");
		expect(spaced(surface.read())).toBe(
			spaced((mode === "rich" ? inRich(flagged) : flagged).replace("⚑", token)),
		);

		act(() => lab().previousMetaphor());
		act(() => lab().decideMetaphor("rework"));
		expect(findFlags(surface.read())).toHaveLength(1);

		await findMetaphors(lab, surface, [name, "anchor"]);
		act(() => lab().decideMetaphor("rework"));
		expect(findFlags(surface.read())).toHaveLength(1);

		act(() => lab().previousMetaphor());
		act(() => lab().decideMetaphor("keep"));
		expect(findFlags(surface.read())).toEqual([]);
		expect([before, inRich(before)]).toContain(surface.read());
	});

	it.each([
		["A [pillar of salt](https://a.b) here. An anchor.", "https://a.b"],
		[
			"A [pillar of salt] here. An anchor.\n\n[pillar of salt]: https://a.b",
			"[pillar of salt]",
		],
		["A **pillar of salt that stands** here. An anchor.", "**"],
	])("leaves the passage around it whole in %j", async (text, kept) => {
		const surface = await open(mode, text);
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar", "anchor"]);
		act(() => lab().decideMetaphor("rework"));
		expect(notes(surface)).toEqual([NOTE]);
		expect(surface.read()).toContain(kept);
		expect(surface.read().split(TOKEN)[0]).toMatch(/^A (\*\*|\[)pillar/);
		act(() => lab().previousMetaphor());
		act(() => lab().decideMetaphor("keep"));
		expect([text, inRich(text)]).toContain(surface.read());
	});

	it("keeps [sic] whole and is not added twice", async () => {
		const surface = await open(mode, "A pillar [sic]. An anchor.");
		const lab = mountLab(surface);
		for (const _run of [1, 2]) {
			const found = surface.read().match(/pillar \\?\[sic\]\./)?.[0] ?? "";
			await findMetaphors(lab, surface, [found, "anchor"]);
			act(() => lab().decideMetaphor("rework"));
			expect(findFlags(surface.read())).toHaveLength(1);
			expect(surface.read()).toMatch(/sic\]\.<!--/);
		}
	});

	it("is followed when it was there before and the words change", async () => {
		const surface = await open(mode, "A pillar. An anchor.");
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar", "anchor"]);
		act(() => lab().decideMetaphor("rework"));
		await findMetaphors(lab, surface, ["pillar", "anchor"]);
		surface.type("pillar", "column");
		act(() => lab().decideMetaphor("rework"));
		expect(notes(surface)).toEqual([NOTE]);
		act(() => lab().previousMetaphor());
		act(() => lab().decideMetaphor("keep"));
		expect(surface.read()).toBe("A column. An anchor.");
	});

	it.each([
		"rework",
		"keep",
	] as const)("is not decided for a metaphor that an edit just removed (%s)", async (choice) => {
		const surface = await open(
			mode,
			"He built a pillar of stone. An anchor waits.",
		);
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar of stone", "anchor"]);
		surface.type("a pillar", "some");
		act(() => lab().decideMetaphor(choice));

		expect(surface.read()).toBe("He built some of stone. An anchor waits.");
		expect(lab().review?.walk).toMatchObject({ at: 1, decided: {} });
		act(() => lab().decideMetaphor("rework"));
		expect(surface.read()).toBe(
			"He built some of stone. An anchor<!--flag: Rework the metaphor: anchor--> waits.",
		);
	});

	it("goes after the words on the screen when text was typed before them", async () => {
		const surface = await open(mode, "He built a pillar. An anchor waits.");
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar", "anchor"]);
		surface.type("He built", "Yesterday they all built");
		act(() => lab().decideMetaphor("rework"));
		expect(surface.read()).toBe(
			`Yesterday they all built a pillar.${TOKEN} An anchor waits.`,
		);
	});
});

it("in Rich, leaves the draft alone when a linked metaphor was replaced", async () => {
	const surface = await open("rich", "A [pillar](https://a.b). An anchor.");
	const lab = mountLab(surface);
	await findMetaphors(lab, surface, ["pillar", "anchor"]);
	surface.type("pillar", "column");
	const typed = surface.read();
	act(() => lab().decideMetaphor("rework"));
	expect(surface.read()).toBe(typed);
	expect(lab().review?.walk?.decided).toEqual({});
});
