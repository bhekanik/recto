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

import { sha256Text } from "@/lib/ai/request-owner";
import { codeMirrorFlagEditing } from "@/lib/editor/codemirror/flags";
import { createPreviewHandle, type EditorHandle } from "@/lib/editor/handle";
import { HeldPlaces } from "@/lib/editor/held-places";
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
import { EDITOR_CHANGE_EVENT, LAB_MARKS_EVENT } from "@/lib/events";
import { CANONICAL_STRINGIFY, normalizeMarkdown } from "@/lib/markdown";
import { flagPlaceIn } from "@/lib/markdown/flag-place";
import { findFlags } from "@/lib/markdown/flags";
import { visibleText } from "@/lib/markdown/visible-text";
import type { Issue } from "@/lib/proofing/types";
import { toast } from "@/lib/ui/toast";
import type { LabMarksDetail, LabReview } from "./lab";
import type { Rewrites } from "./rewrites";

vi.mock("@/lib/ui/toast", () => ({ toast: vi.fn() }));
const runReview = vi.fn();
vi.mock("convex/react", () => ({
	useAction: () => runReview,
	useMutation: () => async () => ({ acknowledged: true }),
	useConvex: () => ({ query: async () => null }),
}));

const parsed = vi.fn<(markdown: string) => void>();
vi.mock("@/lib/markdown/parse", async (original) => {
	const parse = await original<typeof import("@/lib/markdown/parse")>();
	return {
		parseMarkdown: (markdown: string) => {
			parsed(markdown);
			return parse.parseMarkdown(markdown);
		},
		readTree: (markdown: string) => {
			parsed(markdown);
			return parse.readTree(markdown);
		},
	};
});

const { useLab } = await import("./use-lab");
const { MetaphorWalk } = await import("@/components/writing/metaphor-walk");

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
			flags: milkdownFlagEditing(() => view, new HeldPlaces()),
			metaphor: {
				reveal() {},
				flagPlace: (markdown, range) =>
					metaphorFlagPlace(view.state.doc, markdown, range),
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
	let snapshot = { typed: "", canonical: "" };
	const canonical = () => {
		const typed = read();
		if (snapshot.typed !== typed)
			snapshot = { typed, canonical: normalizeMarkdown(typed).trimEnd() };
		return snapshot.canonical;
	};
	return {
		mode,
		read,
		handle: {
			...createPreviewHandle(canonical),
			readOnly: false,
			flags: codeMirrorFlagEditing(() => view, new HeldPlaces()),
			metaphor: {
				reveal() {},
				flagPlace: (markdown, range, note) =>
					flagPlaceIn(read(), markdown, range, note),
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

const SAVED = {
	getHeadNodeId: (): string | null => "node",
	flush(_?: { typedOnly?: boolean }) {},
	hasPendingDraft: () => false,
	getHeldText: () => null,
	hasPendingWrites: false,
	hasQueuedWrites: () => false,
};

function mountLab({ handle, mode }: Surface, controller = SAVED) {
	const lab: { current: ReturnType<typeof useLab> | null } = { current: null };
	const args = {
		registry: { getPrimaryHandle: () => handle },
		activeDocId: "document",
		activePaneId: "pane",
		activeMode: mode,
		enabled: true,
		projectionGeneration: "shown",
		getController: () => ({
			getRecordedText: () => handle.getCanonicalMarkdown(),
			...controller,
		}),
		alternatives: { keep: async () => {}, targets: null },
	} as unknown as Parameters<typeof useLab>[0];
	const Harness = () => {
		lab.current = useLab(args);
		const { review } = lab.current;
		return review
			? createElement(MetaphorWalk, { lab: lab.current, review })
			: null;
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
	phrases: readonly string[],
	skip: number | readonly number[] = 0,
) {
	const text = surface.handle.getCanonicalMarkdown();
	const found = phrases.map((phrase) =>
		text.includes(phrase) ? phrase : normalizeMarkdown(phrase).trim(),
	);
	const start = (phrase: string, group: number) => {
		let from = text.indexOf(phrase);
		const times = typeof skip === "number" ? skip : (skip[group] ?? 0);
		for (let i = 0; i < times; i++) from = text.indexOf(phrase, from + 1);
		return from;
	};
	runReview.mockResolvedValueOnce({
		assessment: "",
		findings: found.map((phrase, group) => ({
			from: start(phrase, group),
			to: start(phrase, group) + phrase.length,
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
		["A pillar. An anchor.", "pillar.", "A pillar. An anchor.⚑"],
		["A pillar here.\n\nAn anchor.", "pillar", "A pillar here.⚑\n\nAn anchor."],
		[
			"He said “pillar.”\n\nAn anchor.",
			"“pillar.”",
			"He said “pillar.”⚑\n\nAn anchor.",
		],
		["A **pillar**\n\nAn anchor.", "pillar", "A **pillar**⚑\n\nAn anchor."],
		[
			"A **pillar**ed wall. An anchor.",
			"pillar",
			"A **pillar**ed wall. An anchor.⚑",
		],
		[
			"A [pillar](https://a.b)\n\nAn anchor.",
			"pillar",
			"A [pillar](https://a.b)⚑\n\nAn anchor.",
		],
		[
			"A [pillar](https://a.b/c_(d)). An anchor.",
			"[pillar](https://a.b/c_(d)).",
			"A [pillar](https://a.b/c_(d)). An anchor.⚑",
		],
		[
			'A [pillar](https://a.b "a title") here. An anchor.',
			"pillar",
			'A [pillar](https://a.b "a title") here. An anchor.⚑',
		],
		[
			"A [pillar of ](https://a.b)stone. An anchor.",
			"pillar",
			"A [pillar of ](https://a.b)stone. An anchor.⚑",
		],
		[`A [pillar]. An anchor.${REF}`, "pillar", `A [pillar]. An anchor.⚑${REF}`],
		[
			`A [pillar][]. An anchor.${REF}`,
			"[pillar][].",
			`A [pillar][]. An anchor.⚑${REF}`,
		],
		[
			`A [pillar][ref]. An anchor.${REFERENCE}`,
			"[pillar][ref].",
			`A [pillar][ref]. An anchor.⚑${REFERENCE}`,
		],
		[
			"他是柱子。锚在这里。anchor",
			"柱子",
			"他是柱子。锚在这里。anchor⚑",
			"柱子",
		],
		[
			"Un cafe\u0301.\n\nAn anchor.",
			"cafe\u0301",
			"Un cafe\u0301.⚑\n\nAn anchor.",
			"cafe\u0301",
		],
		["# A pillar ##\n\nAn anchor.", "pillar", "# A pillar⚑ ##\n\nAn anchor."],
		["A pillar\n===\n\nAn anchor.", "pillar", "A pillar⚑\n===\n\nAn anchor."],
		[
			"A pillar ![mast](https://a.b/c.png)\n\nAn anchor.",
			"pillar",
			"A pillar ![mast](https://a.b/c.png)⚑\n\nAn anchor.",
		],
		[
			"A pillar\\\nof salt.\n\nAn anchor.",
			"pillar",
			"A pillar\\\nof salt.⚑\n\nAn anchor.",
		],
		[
			"The pillar&rsquo;s shadow.\n\nAn anchor.",
			"pillar&rsquo;s",
			"The pillar&rsquo;s shadow.⚑\n\nAn anchor.",
			"pillar’s",
		],
		[
			"It&#39;s a pillar. It's an anchor.",
			"pillar",
			"It&#39;s a pillar. It's an anchor.⚑",
		],
		[
			"A wall&mdash;pillar&amp;map waits.\n\nAn anchor.",
			"pillar",
			"A wall&mdash;pillar&amp;map waits.⚑\n\nAn anchor.",
		],
		[
			"A pillar\\\\ waits.\n\nAn anchor.",
			"pillar",
			"A pillar\\\\ waits.⚑\n\nAn anchor.",
		],
		[
			"A `pillar `waits.\n\nAn anchor.",
			"pillar",
			"A `pillar `waits.⚑\n\nAn anchor.",
		],
		[
			"| A | B |\n| - | - |\n| pillar | anchor |",
			"pillar",
			"| A | B |\n| - | - |\n| pillar⚑ | anchor |",
		],
		[
			"| A | B |\n| - | - |\n| pillar \\| stone | anchor |",
			"pillar \\| stone",
			"| A | B |\n| - | - |\n| pillar \\| stone⚑ | anchor |",
			"pillar / stone",
		],
		["- A pillar\n- An anchor", "pillar", "- A pillar⚑\n- An anchor"],
		[
			"> A pillar\n> stands.\n\nAn anchor.",
			"pillar",
			"> A pillar\n> stands.⚑\n\nAn anchor.",
		],
	];

const inRich = (text: string) =>
	text
		.replace("&rsquo;", "’")
		.replace("&#39;", "'")
		.replace("&mdash;", "—")
		.replace("&amp;", "\\&")
		.replace("\\\\", "\\")
		.replace("⚑ ##", "⚑")
		.replace(/^(.*)\n===/, "# $1")
		.replace("pillar of ](https://a.b)", "pillar of](https://a.b) ")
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

		const again = [phrase, name].find((one) => surface.read().includes(one));
		await findMetaphors(lab, surface, [again ?? "", "anchor"]);
		act(() => lab().decideMetaphor("rework"));
		expect(findFlags(surface.read())).toHaveLength(1);

		act(() => lab().previousMetaphor());
		act(() => lab().decideMetaphor("keep"));
		expect(findFlags(surface.read())).toEqual([]);
		expect([before, inRich(before)]).toContain(surface.read());
	});

	it.each([
		1, 2, 3, 4,
	])("goes to paragraph %i of four that are the same", async (nth) => {
		const same =
			"The same long sentence about a quiet pillar of stone that stands by the river in the rain.";
		const surface = await open(mode, [same, same, same, same].join("\n\n"));
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar"], nth - 1);
		act(() => lab().decideMetaphor("rework"));
		const paragraphs = surface.read().split("\n\n");
		expect(paragraphs.map((one) => one.includes("<!--"))).toEqual(
			[1, 2, 3, 4].map((one) => one === nth),
		);
	});

	it.each([
		"```\nA pillar stands.\n```\n\nAn anchor.",
		"[pillar]: https://a.b\n\nAn anchor.",
	])("is not offered in %j", async (text) => {
		const surface = await open(mode, text);
		const before = surface.read();
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar", "anchor"]);
		act(() => lab().decideMetaphor("rework"));
		expect(surface.read()).toBe(before);
		expect(lab().review?.walk?.decided).toEqual({});
	});

	it("is one of its own for each metaphor with the same words in a paragraph", async () => {
		const text = "A pillar here. A pillar there. An anchor.";
		const surface = await open(mode, text);
		const lab = mountLab(surface);
		const decide = (choice: "keep" | "rework") =>
			act(() => lab().decideMetaphor(choice));
		await findMetaphors(lab, surface, ["pillar", "pillar"], [0, 1]);
		decide("rework");
		decide("rework");
		expect(notes(surface)).toEqual([NOTE, NOTE]);
		act(() => lab().walkMetaphors());
		decide("keep");
		expect(notes(surface)).toEqual([NOTE]);
		decide("keep");
		expect(surface.read()).toBe(text);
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
			"He built some of stone. An anchor waits.<!--flag: Rework the metaphor: anchor-->",
		);
	});

	it("does not make a typing pause read the whole draft", async () => {
		const text = Array.from(
			{ length: 60 },
			(_, i) => `Paragraph ${i} has a [pillar](https://a.b/${i}) of its own.`,
		).join("\n\n");
		const surface = await open(mode, text);
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar](https://a.b/3)", "pillar"]);
		vi.useFakeTimers();
		surface.type("Paragraph 0", "The first");
		surface.handle.getCanonicalMarkdown();
		parsed.mockClear();
		act(() => {
			window.dispatchEvent(
				new CustomEvent(EDITOR_CHANGE_EVENT, {
					detail: { documentId: "document" },
				}),
			);
			vi.advanceTimersByTime(1000);
		});
		vi.useRealTimers();
		expect(lab().review?.text).toContain("The first has");
		expect(parsed).toHaveBeenCalled();
		for (const [markdown] of parsed.mock.calls)
			expect(markdown.length).toBeLessThan(200);
	});

	it("goes after the paragraph on the screen when text was typed before them", async () => {
		const surface = await open(mode, "He built a pillar. An anchor waits.");
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar", "anchor"]);
		surface.type("He built", "Yesterday they all built");
		act(() => lab().decideMetaphor("rework"));
		expect(surface.read()).toBe(
			`Yesterday they all built a pillar. An anchor waits.${TOKEN}`,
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

const REST = "\n\nAn anchor waits.\n\nA beacon.";
const TABLE =
	"| Image  | Note   |\n| ------ | ------ |\n| pillar | first  |\n| anchor | second |\n\nA beacon stands.";
const FLAGGED_TABLE = `| Image                                          | Note   |\n| ---------------------------------------------- | ------ |\n| pillar${TOKEN} | first  |\n| anchor                                         | second |\n\nA beacon stands.`;

const REWRITTEN: [mode: Mode, text: string, phrase: string][] = [
	...MODES.flatMap((mode): [Mode, string, string][] => [
		[mode, TABLE, "pillar"],
		[mode, TABLE.replace("pillar", "stone pillar"), "stone pillar"],
		[mode, "[pillar][] anchor. A beacon.\n\n[pillar]: https://a.b", "pillar"],
	]),
	["rich", `A *pillar* stands.${REST}`, "pillar"],
	["rich", `A __pillar__ stands.${REST}`, "pillar"],
	["rich", `A ~pillar~ stands.${REST}`, "pillar"],
	["rich", `* pillar\n* other${REST}`, "pillar"],
	["rich", `1) pillar\n2) other${REST}`, "pillar"],
	["rich", `pillar\n===${REST}`, "pillar"],
	["rich", `The pillar&rsquo;s shadow.${REST}`, "pillar&rsquo;s"],
	["rich", `He saw &ldquo;dark storm&rdquo; ahead.${REST}`, "dark storm"],
	["rich", `Un caf&eacute;.${REST}`, "caf&eacute;"],
	["rich", `A pillar\\! stands.${REST}`, "pillar\\!"],
	["rich", `A | B\n- | -\nx | pillar${REST}`, "pillar"],
	["rich", `A *pillar* *anchor*.\n\nA beacon.`, "pillar"],
];

const shownWords = (review: LabReview | null) =>
	review?.findings.map(({ from, to }) => {
		expect(review.text.slice(from, to)).not.toContain("<!--");
		return visibleText(review.text, from, to);
	});

describe.each(
	REWRITTEN,
)("in %s, a choice about %j on %j", (mode, text, phrase) => {
	it("is kept for that metaphor, and every metaphor is shown", async () => {
		const surface = await open(mode, text);
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, [phrase, "anchor", "beacon"]);
		const words = shownWords(lab().review);

		act(() => lab().decideMetaphor("rework"));
		expect(notes(surface)).toHaveLength(1);
		expect(shownWords(lab().review)).toEqual(words);
		expect(lab().review?.walk).toMatchObject({
			at: 1,
			decided: { 0: "rework" },
		});

		act(() => lab().previousMetaphor());
		expect(lab().review?.walk?.at).toBe(0);
		act(() => lab().decideMetaphor("keep"));
		expect(notes(surface)).toEqual([]);
		expect(shownWords(lab().review)).toEqual(words);
		expect(lab().review?.walk).toEqual({
			at: 1,
			decided: { 0: "keep" },
			flags: {},
		});
	});
});

describe.each(
	MODES,
)("in %s, a table with metaphors in its first column", (mode) => {
	it("gives each its own flag, and takes each away again", async () => {
		const surface = await open(mode, TABLE.replace("anchor", "pillar"));
		const lab = mountLab(surface);
		await findMetaphors(
			lab,
			surface,
			["pillar", "pillar", "beacon"],
			[0, 1, 0],
		);
		act(() => lab().decideMetaphor("rework"));
		act(() => lab().decideMetaphor("rework"));
		expect(surface.read().match(/\| pillar<!--/g)).toHaveLength(2);
		expect(lab().review?.walk).toMatchObject({
			at: 2,
			decided: { 0: "rework", 1: "rework" },
		});
		act(() => lab().previousMetaphor());
		act(() => lab().previousMetaphor());
		act(() => lab().decideMetaphor("keep"));
		expect(surface.read()).toMatch(/\| pillar +\| first/);
		expect(surface.read()).toMatch(/\| pillar<!--.*--> +\| second/);
		act(() => lab().decideMetaphor("keep"));
		expect(notes(surface)).toEqual([]);
	});

	it("loses only its own flag when an earlier run left one", async () => {
		const surface = await open(mode, FLAGGED_TABLE);
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar", "anchor", "beacon"]);
		act(() => lab().decideMetaphor("keep"));
		expect(notes(surface)).toEqual([]);
		expect(lab().review?.walk).toMatchObject({ at: 1, decided: { 0: "keep" } });
		expect(shownWords(lab().review)).toEqual(["pillar", "anchor", "beacon"]);
	});

	it("keeps them all when a heading of the column changes", async () => {
		const surface = await open(mode, TABLE);
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, ["pillar", "anchor", "beacon"]);
		act(() => lab().decideMetaphor("rework"));
		surface.type("Image", "A much longer heading than any flag could ever be");
		act(() => lab().previousMetaphor());
		expect(shownWords(lab().review)).toEqual(["pillar", "anchor", "beacon"]);
		expect(lab().review?.walk?.at).toBe(0);
		act(() => lab().decideMetaphor("keep"));
		expect(notes(surface)).toEqual([]);
	});
});

const ROWS =
	"| Image      | Note   |\n| ---------- | ------ |\n| the pillar | first  |\n| pillar     | second |\n| pillar     | third  |\n\nA beacon stands.";
const FLAGGED_ROWS = normalizeMarkdown(
	ROWS.replace(/pillar/g, `pillar${TOKEN}`),
).trimEnd();
const FLAGGED_ITEMS = `* the pillar${TOKEN}\n* pillar${TOKEN}\n* pillar${TOKEN}\n\nA beacon stands.`;
const PILLARS = ["pillar", "pillar", "pillar", "beacon"];

const flagsByLine = (surface: Surface) =>
	surface
		.read()
		.split("\n")
		.filter((line) => line.includes("pillar"))
		.map((line) => line.split(TOKEN).length - 1);

describe.each<[mode: Mode, where: string, text: string]>([
	...MODES.map((mode): [Mode, string, string] => [mode, "rows", FLAGGED_ROWS]),
	["rich", "items of an untidy list", FLAGGED_ITEMS],
])("in %s, equal flags of an earlier run in %s", (mode, _where, text) => {
	it("go one by one, each from its own line", async () => {
		const surface = await open(mode, text);
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, PILLARS, [0, 2, 4, 0]);
		act(() => lab().decideMetaphor("keep"));
		expect(flagsByLine(surface)).toEqual([0, 1, 1]);
		act(() => lab().decideMetaphor("keep"));
		expect(flagsByLine(surface)).toEqual([0, 0, 1]);
		act(() => lab().decideMetaphor("keep"));
		expect(flagsByLine(surface)).toEqual([0, 0, 0]);
	});
});

describe.each(MODES)("in %s, equal flags in the rows of a table", (mode) => {
	it("stay with their rows when an earlier row gets a flag later", async () => {
		const surface = await open(mode, ROWS);
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, PILLARS, [0, 1, 2, 0]);
		act(() => lab().decideMetaphor("keep"));
		act(() => lab().decideMetaphor("rework"));
		act(() => lab().decideMetaphor("rework"));
		for (let i = 0; i < 3; i++) act(() => lab().previousMetaphor());
		act(() => lab().decideMetaphor("rework"));
		expect(flagsByLine(surface)).toEqual([1, 1, 1]);
		act(() => lab().decideMetaphor("keep"));
		expect(flagsByLine(surface)).toEqual([1, 0, 1]);
		act(() => lab().decideMetaphor("keep"));
		expect(flagsByLine(surface)).toEqual([1, 0, 0]);
	});

	it("are taken in order when two are in one cell", async () => {
		const surface = await open(
			mode,
			normalizeMarkdown(ROWS.replace("the pillar", "a pillar or pillar")),
		);
		const lab = mountLab(surface);
		await findMetaphors(lab, surface, PILLARS, [0, 1, 2, 0]);
		for (let i = 0; i < 3; i++) act(() => lab().decideMetaphor("rework"));
		expect(flagsByLine(surface)).toEqual([2, 1, 0]);
		for (let i = 0; i < 3; i++) act(() => lab().previousMetaphor());
		act(() => lab().decideMetaphor("keep"));
		expect(flagsByLine(surface)).toEqual([1, 1, 0]);
		act(() => lab().decideMetaphor("keep"));
		expect(flagsByLine(surface)).toEqual([0, 1, 0]);
		act(() => lab().decideMetaphor("keep"));
		expect(flagsByLine(surface)).toEqual([0, 0, 0]);
	});
});

it("never gives the choice to the next metaphor when the decided one is lost", async () => {
	const surface = await open("raw", "A pillar.\n\nAn anchor.\n\nA beacon.");
	const lab = mountLab(surface);
	await findMetaphors(lab, surface, ["pillar", "anchor", "beacon"]);
	const { flags } = surface.handle;
	if (!flags) throw new Error("no flags");
	const insertAt = flags.insertAt.bind(flags);
	flags.insertAt = (at, note) => {
		const index = insertAt(at, note);
		surface.type("A pillar", "Two walls and a door");
		return index;
	};
	act(() => lab().decideMetaphor("rework"));
	expect(lab().review?.walk).toMatchObject({
		at: 1,
		decided: { 0: "rework" },
	});
});

it("reads the text at the node saved for it, also when the writer types during the wait", async () => {
	const surface = await open("raw", "A first pillar.");
	let saved = surface.read();
	let head = 1;
	let isQueued = false;
	const lab = mountLab(surface, {
		...SAVED,
		getHeadNodeId: () => `node ${head}`,
		flush() {
			if (surface.read() === saved) return;
			saved = surface.read();
			head += 1;
			isQueued = true;
		},
		hasQueuedWrites: () => isQueued,
	});
	const wait = (ms: number) =>
		act(() => new Promise((resolve) => setTimeout(resolve, ms)));
	runReview.mockClear();
	surface.type("first", "second");
	let pass = Promise.resolve();
	act(() => {
		pass = lab().startReview("metaphors");
	});
	await wait(150);
	surface.type("second", "third");
	isQueued = false;
	await wait(150);
	expect(runReview).not.toHaveBeenCalled();

	isQueued = false;
	runReview.mockResolvedValueOnce({ assessment: "", findings: [] });
	await act(() => pass);
	expect(runReview).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			sourceNodeId: "node 3",
			sourceHash: await sha256Text("A third pillar."),
		}),
	);
});

const rangeOf = (markdown: string, from = markdown.indexOf("various")) => ({
	from,
	to: from + "various".length,
});

const SEEN =
	"Before it.\n\n- One thing. The _film_ explores [love](https://a.b) in its various forms. After.";

it.each(MODES)("rewrites the marked sentence in %s", async (mode) => {
	const surface = await open(mode, SEEN);
	const markdown = surface.handle.getCanonicalMarkdown();
	Object.assign(surface.handle, {
		checks: { rangeIn: () => rangeOf(markdown) },
	});
	const commitWriting = vi.fn();
	const lab = mountLab(surface, {
		...SAVED,
		nodes: [],
		materializeAt: () => markdown,
		commitWriting,
	} as typeof SAVED);
	runReview.mockResolvedValueOnce({
		rewrites: [
			"The _film_ explores love.",
			"The film explores [love](https://a.b) in its forms.",
		],
	});
	const issue = { id: "x", text: "various", message: "Vague." } as Issue;
	const answer: { current: Rewrites | null } = { current: null };
	await act(async () => {
		answer.current = await lab().rewriteIssue(issue, { isQuiet: true });
	});
	const passage =
		"The _film_ explores [love](https://a.b) in its various forms.";
	expect(runReview).toHaveBeenLastCalledWith(
		expect.objectContaining({
			passage,
			passageFrom: markdown.indexOf(passage),
			problem: "Vague. (various)",
		}),
	);
	const text = "The film explores [love](https://a.b) in its forms.";
	expect(answer.current?.texts).toEqual([text]);
	if (!answer.current) throw new Error("no answer");
	expect(lab().applyRewrite(answer.current, text)).toBe(true);
	expect(commitWriting).toHaveBeenCalledWith(
		expect.any(String),
		markdown.replace(passage, text),
	);
	surface.type("various", "many");
	expect(lab().applyRewrite(answer.current, text)).toBe(false);
	expect(commitWriting).toHaveBeenCalledOnce();
});

describe("a click on a marked word", () => {
	const issue = { id: "x", text: "various", message: "Vague." } as Issue;
	const COPY = "It has various forms.";
	const NEEDS_EDIT =
		"Assist cannot read this draft until you edit it once. Change a word, then try again.";

	async function mount(shown: string, saved: string | null, clickedAt = 0) {
		const surface = await open("raw", shown);
		const at = shown.indexOf("various", clickedAt);
		Object.assign(surface.handle, {
			checks: { rangeIn: () => rangeOf(shown, at) },
		});
		const draft = { saved, isTyped: false };
		const flush = vi.fn((_?: { typedOnly?: boolean }) => {
			if (!draft.isTyped) return;
			draft.isTyped = false;
			draft.saved = surface.handle.getCanonicalMarkdown();
		});
		const commitWriting = vi.fn();
		const lab = mountLab(surface, {
			...SAVED,
			nodes: [],
			materializeAt: () => shown,
			getRecordedText: () => draft.saved,
			hasPendingDraft: () => draft.isTyped,
			flush,
			commitWriting,
		} as typeof SAVED);
		runReview.mockReset();
		runReview.mockResolvedValue({ rewrites: ["It has forms."] });
		vi.mocked(toast).mockClear();
		const ask = async (isQuiet = true) => {
			const answer: { current: Rewrites | null } = { current: null };
			await act(async () => {
				answer.current = await lab().rewriteIssue(issue, { isQuiet });
			});
			return answer.current;
		};
		return { surface, lab, draft, flush, commitWriting, ask };
	}

	it("asks about the copy that was clicked", async () => {
		const markdown = `${COPY}\n\nNew section.\n\n${COPY}`;
		const from = markdown.lastIndexOf(COPY);
		const { ask, flush } = await mount(markdown, markdown, from);
		expect(await ask()).toEqual({
			documentId: "document",
			draft: markdown,
			passage: COPY,
			from,
			texts: ["It has forms."],
		});
		expect(runReview).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				sourceNodeId: "node",
				sourceHash: await sha256Text(markdown),
				passage: COPY,
				passageFrom: from,
			}),
		);
		expect(flush).not.toHaveBeenCalled();
	});

	it.each([
		["has other words", "A _first_ one.\n\n", "A *second* one.\n\n"],
		["is older than the words on screen", "Held words.\n\n", ""],
	])("sends and stores nothing when the saved draft %s", async (_how, shown, saved) => {
		const { ask, draft } = await mount(shown + COPY, saved + COPY);
		expect(await ask()).toBeNull();
		expect(toast).not.toHaveBeenCalled();
		expect(await ask(false)).toBeNull();
		expect(toast).toHaveBeenCalledExactlyOnceWith(NEEDS_EDIT, "info");
		expect(draft.saved).toBe(saved + COPY);
		expect(runReview).not.toHaveBeenCalled();
	});

	it("asks about the text on screen when the saved draft is the same in another form", async () => {
		const shown = `A _first_ one.\n\n${COPY}\n`;
		const saved = `A *first* one.\n\n${COPY}\n`;
		const { ask, draft, flush, surface } = await mount(shown, saved);
		Object.assign(surface.handle, { getCanonicalMarkdown: () => shown });
		expect(await ask()).toMatchObject({
			draft: shown,
			passage: COPY,
			texts: ["It has forms."],
		});
		expect(runReview).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				sourceHash: await sha256Text(saved),
				shown,
			}),
		);
		expect(flush).not.toHaveBeenCalled();
		expect(draft.saved).toBe(saved);
	});

	it("stores typed words for the button, and waits for them after a click", async () => {
		const { ask, draft, flush } = await mount(`${COPY} Typed.`, COPY);
		draft.isTyped = true;
		expect((await ask(false))?.texts).toEqual(["It has forms."]);
		expect(flush).toHaveBeenCalledWith({ typedOnly: true });
		expect(draft.saved).toBe(`${COPY} Typed.`);

		draft.saved = COPY;
		draft.isTyped = true;
		flush.mockClear();
		runReview.mockClear();
		setTimeout(() => {
			draft.isTyped = false;
			draft.saved = `${COPY} Typed.`;
		}, 150);
		expect((await ask())?.texts).toEqual(["It has forms."]);
		expect(flush).not.toHaveBeenCalled();
		expect(runReview).toHaveBeenCalledOnce();
	});

	const mark = (surface: Awaited<ReturnType<typeof open>>, at = 0) =>
		Object.assign(surface.handle, {
			checks: {
				rangeIn: () =>
					rangeOf(surface.read(), surface.read().indexOf("various", at)),
			},
		});

	it("keeps an answer for its sentence, at the place of the mark", async () => {
		const { ask, lab, surface, commitWriting } = await mount(COPY, COPY);
		expect(lab().recallRewrites(issue)).toBeNull();
		await ask();
		const edited = `New words.\n\n${COPY}\n\n${COPY}`;
		surface.type(COPY, edited);
		const from = edited.lastIndexOf(COPY);
		mark(surface, from);
		const known = lab().recallRewrites(issue);
		expect(known).toEqual({
			documentId: "document",
			draft: edited,
			passage: COPY,
			from,
			texts: ["It has forms."],
		});
		expect(runReview).toHaveBeenCalledOnce();
		if (!known) throw new Error("no answer");
		expect(lab().applyRewrite(known, "It has forms.")).toBe(true);
		expect(commitWriting).toHaveBeenCalledWith(
			expect.any(String),
			`New words.\n\n${COPY}\n\nIt has forms.`,
		);
	});

	it("forgets an answer for a sentence or a problem that changed", async () => {
		const { ask, lab, surface } = await mount(COPY, COPY);
		await ask();
		mark(surface);
		const known = lab().recallRewrites(issue);
		if (!known) throw new Error("no answer");
		expect(lab().isCurrentRewrite(known)).toBe(true);
		expect(lab().recallRewrites({ ...issue, message: "Too long." })).toBeNull();
		surface.type("forms", "shapes");
		expect(lab().isCurrentRewrite(known)).toBe(false);
		expect(lab().recallRewrites(issue)).toBeNull();
	});

	it("shows nothing when other words changed while Assist wrote, and keeps the answer", async () => {
		const { ask, lab, surface } = await mount(COPY, COPY);
		mark(surface);
		runReview.mockImplementationOnce(async () => {
			surface.type(COPY, `New words.\n\n${COPY}`);
			return { rewrites: ["It has forms."] };
		});
		expect(await ask()).toBeNull();
		expect(lab().recallRewrites(issue)).toMatchObject({
			draft: `New words.\n\n${COPY}`,
			from: 12,
			texts: ["It has forms."],
		});
	});

	it("shows nothing when the sentence changed while Assist wrote", async () => {
		const { ask, surface } = await mount(COPY, COPY);
		mark(surface);
		runReview.mockImplementationOnce(async () => {
			surface.type("forms", "shapes");
			return { rewrites: ["It has forms."] };
		});
		expect(await ask()).toBeNull();
	});

	it.each([
		[
			"the clicked copy was edited",
			(one: string) => one.replace("various forms", "many shapes"),
		],
		[
			"the clicked copy was edited and another one added",
			(one: string) =>
				`${one.replace("various forms", "many shapes")}\n\n${COPY}`,
		],
		["a copy came before it", (one: string) => `${COPY}\n\n${one}`],
		["only another paragraph was edited", (one: string) => `${one}\n\nMore.`],
	])("replaces and stores nothing when %s", async (_what, edit) => {
		const markdown = `${COPY}\n\n${COPY}`;
		const { ask, lab, surface, flush, commitWriting } = await mount(
			markdown,
			markdown,
		);
		const answer = await ask();
		if (!answer) throw new Error("no answer");
		const edited = edit(markdown);
		surface.type(markdown, edited);
		expect(lab().applyRewrite(answer, "It has forms.")).toBe(false);
		expect(toast).toHaveBeenCalledExactlyOnceWith(
			"The draft changed, so nothing was replaced. Ask for new suggestions.",
			"info",
		);
		expect(surface.read()).toBe(edited);
		expect(flush).not.toHaveBeenCalled();
		expect(commitWriting).not.toHaveBeenCalled();
	});

	it("does not use an answer in another document with the same words", async () => {
		const { ask, lab, commitWriting } = await mount(COPY, COPY);
		const answer = await ask();
		if (!answer) throw new Error("no answer");
		expect(answer.documentId).toBe("document");
		const elsewhere = { ...answer, documentId: "another" };
		expect(lab().applyRewrite(elsewhere, "It has forms.")).toBe(false);
		expect(commitWriting).not.toHaveBeenCalled();
		expect(lab().applyRewrite(answer, "It has forms.")).toBe(true);
	});

	it.each([
		[
			"**It has forms.",
			"**It has forms.**",
			"**It has forms.** **It ends** here.",
		],
		["It has forms.", "It has forms.", "It has forms. **It ends** here."],
	])("closes the bold that %s cuts", async (text, closed, written) => {
		const markdown = "**It has various forms. It ends** here.";
		const { ask, lab, commitWriting } = await mount(markdown, markdown);
		runReview.mockResolvedValueOnce({ rewrites: [text] });
		const answer = await ask();
		expect(answer?.texts).toEqual([closed]);
		if (!answer) throw new Error("no answer");
		expect(lab().applyRewrite(answer, closed)).toBe(true);
		expect(commitWriting).toHaveBeenCalledWith(expect.any(String), written);
	});

	it("shows and makes no rewrite that breaks or leaves a mark", async () => {
		const markdown = `${COPY} Use \`code\` now.`;
		const { ask, lab, commitWriting } = await mount(markdown, markdown);
		runReview.mockResolvedValueOnce({
			rewrites: ["It has `forms.", "*It has forms.", "It has forms."],
		});
		const answer = await ask();
		expect(answer?.texts).toEqual(["It has forms."]);
		if (!answer) throw new Error("no answer");
		expect(lab().applyRewrite(answer, "It has `forms.")).toBe(false);
		expect(commitWriting).not.toHaveBeenCalled();
	});
});
