import {
	defaultValueCtx,
	Editor,
	editorViewCtx,
	rootCtx,
} from "@milkdown/core";
import { commonmark } from "@milkdown/preset-commonmark";
import { gfm } from "@milkdown/preset-gfm";
import { $prose, getMarkdown } from "@milkdown/utils";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { createPreviewHandle } from "@/lib/editor/handle";
import { flagPlugin, milkdownFlagEditing } from "@/lib/editor/milkdown/flags";
import {
	currentMetaphor,
	labPluginKey,
	setLabMeta,
	writingPlugin,
} from "@/lib/editor/milkdown/writing-plugin";
import { LAB_MARKS_EVENT } from "@/lib/events";
import { findFlags } from "@/lib/markdown/flags";
import type { LabMarksDetail } from "./lab";

const runReview = vi.fn();
vi.mock("convex/react", () => ({
	useAction: () => runReview,
	useMutation: () => async () => ({ acknowledged: true }),
	useConvex: () => ({ query: async () => null }),
}));

const { useLab } = await import("./use-lab");

async function openRich(markdown: string) {
	const root = document.body.appendChild(document.createElement("div"));
	const editor = await Editor.make()
		.config((ctx) => {
			ctx.set(rootCtx, root);
			ctx.set(defaultValueCtx, markdown);
		})
		.use(commonmark)
		.use(gfm)
		.use($prose(() => flagPlugin()))
		.use($prose(() => writingPlugin(labPluginKey, setLabMeta)))
		.create();
	const view = editor.ctx.get(editorViewCtx);
	window.addEventListener(LAB_MARKS_EVENT, (event) => {
		const { marks } = (event as CustomEvent<LabMarksDetail>).detail;
		view.dispatch(view.state.tr.setMeta(setLabMeta, marks));
	});
	const read = () => editor.action(getMarkdown()).trim();
	return {
		read,
		handle: {
			...createPreviewHandle(read),
			readOnly: false,
			flags: milkdownFlagEditing(() => view),
			metaphor: {
				reveal() {},
				end: () => currentMetaphor(view.state)?.to ?? null,
			},
		},
		type(words: string, text: string) {
			let at = -1;
			view.state.doc.descendants((node, pos) => {
				const found = node.text?.indexOf(words) ?? -1;
				if (at === -1 && found !== -1) at = pos + found;
			});
			view.dispatch(view.state.tr.insertText(text, at, at + words.length));
		},
	};
}

type Rich = Awaited<ReturnType<typeof openRich>>;

function mountLab({ handle }: Rich) {
	const lab: { current: ReturnType<typeof useLab> | null } = { current: null };
	const args = {
		registry: { getPrimaryHandle: () => handle },
		activeDocId: "document",
		activePaneId: "pane",
		activeMode: "rich",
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
	rich: Rich,
	found: readonly string[],
) {
	const text = rich.read();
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

const notes = (rich: Rich) => findFlags(rich.read()).map(({ note }) => note);

it.each([
	["He built a pillar. An anchor waits.", "pillar.", "pillar.<!--"],
	['He called it "pillar" today. An anchor waits.', '"pillar"', 'pillar"<!--'],
	["He built a **pillar**. An anchor waits.", "pillar**.", "<!--"],
	["He built a pillar. An anchor waits.", "pillar", "pillar<!--"],
])("in Rich, flags and unflags the metaphor in %j", async (text, phrase, place) => {
	// @ts-expect-error React's act environment flag is not in the DOM typings.
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
	const rich = await openRich(text);
	const lab = mountLab(rich);
	await findMetaphors(lab, rich, [phrase, "anchor"]);

	act(() => lab().decideMetaphor("rework"));
	expect(notes(rich)).toEqual(["Rework the metaphor: pillar"]);
	expect(rich.read()).toContain(place);

	act(() => lab().previousMetaphor());
	act(() => lab().decideMetaphor("rework"));
	expect(notes(rich)).toEqual(["Rework the metaphor: pillar"]);

	act(() => lab().previousMetaphor());
	act(() => lab().decideMetaphor("keep"));
	expect(rich.read()).toBe(text);
});

it("in a later run, follows a flag that was there before", async () => {
	const rich = await openRich("He built a pillar. An anchor waits.");
	const lab = mountLab(rich);
	await findMetaphors(lab, rich, ["pillar", "anchor"]);
	act(() => lab().decideMetaphor("rework"));

	await findMetaphors(lab, rich, ["pillar", "anchor"]);
	rich.type("pillar", "column");
	act(() => lab().decideMetaphor("rework"));
	expect(notes(rich)).toEqual(["Rework the metaphor: pillar"]);
	act(() => lab().previousMetaphor());
	act(() => lab().decideMetaphor("keep"));
	expect(rich.read()).toBe("He built a column. An anchor waits.");
});
