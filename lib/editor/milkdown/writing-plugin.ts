import type { Mark, Node as PMNode } from "@milkdown/prose/model";
import { type EditorState, Plugin, PluginKey } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import {
	countUpTo,
	placesAfter,
	type VisibleText,
} from "@/lib/markdown/visible-text";
import { markLocator, type TextRun } from "@/lib/writing/locate";
import type { WritingMark } from "@/lib/writing/marks";

export const writingPluginKey = new PluginKey<DecorationSet>("RECTO_WRITING");
/** Transaction meta key carrying fresh `WritingMark[]` for the rich editor. */
export const setWritingMeta = "recto-set-writing";
/** The Lab's cuts and findings: a layer of their own, pushed by the shell. */
export const labPluginKey = new PluginKey<DecorationSet>("RECTO_LAB");
export const setLabMeta = "recto-set-lab";

function textRunsOf(doc: PMNode): TextRun[] {
	const runs: TextRun[] = [];
	doc.descendants((node, pos) => {
		if (node.isText && node.text) runs.push({ text: node.text, pos });
		return true;
	});
	return runs;
}

/**
 * Rich-mode positions are tree positions, not Markdown offsets, so each mark
 * is found by its text, in document order, within a single text leaf, or by
 * the letters around it when it carries its context. Display only: a passage that cannot be found this way is simply not drawn here; raw
 * and vim draw it exactly.
 */
function decorate(doc: PMNode, marks: WritingMark[]): DecorationSet {
	const segments = textRunsOf(doc);
	const decorations: Decoration[] = [];
	const locate = marks.some((mark) => mark.context)
		? markLocator(segments)
		: null;
	let segment = 0;
	let offset = 0;
	for (const mark of marks) {
		if (mark.text.length === 0) continue;
		const exact = mark.context && locate?.(mark);
		if (exact) {
			decorations.push(
				Decoration.inline(
					exact.from,
					exact.to,
					{ class: `recto-writing-${mark.kind}` },
					{ kind: mark.kind },
				),
			);
			continue;
		}
		if (mark.kind !== "lab-finding" && mark.context) continue;
		for (let index = segment; index < segments.length; index++) {
			const current = segments[index];
			if (!current) break;
			const at = current.text.indexOf(
				mark.text,
				index === segment ? offset : 0,
			);
			if (at === -1) continue;
			decorations.push(
				Decoration.inline(
					current.pos + at,
					current.pos + at + mark.text.length,
					{
						class: `recto-writing-${mark.kind}`,
						...(mark.index === undefined
							? {}
							: { "data-lab-cut": String(mark.index) }),
					},
				),
			);
			segment = index;
			offset = at + mark.text.length;
			break;
		}
	}
	return DecorationSet.create(doc, decorations);
}

export function writingPlugin(
	key = writingPluginKey,
	meta = setWritingMeta,
): Plugin<DecorationSet> {
	return new Plugin<DecorationSet>({
		key,
		state: {
			init: () => DecorationSet.empty,
			apply(tr, set) {
				const marks = tr.getMeta(meta) as WritingMark[] | undefined;
				if (marks) return decorate(tr.doc, marks);
				return set.map(tr.mapping, tr.doc);
			},
		},
		props: {
			decorations(state) {
				return key.getState(state) ?? null;
			},
		},
	});
}

export function currentMetaphor(
	state: EditorState,
): { from: number; to: number } | null {
	const marks = labPluginKey
		.getState(state)
		?.find(
			undefined,
			undefined,
			(spec) => spec.kind === "lab-metaphor-current",
		);
	if (!marks?.length) return null;
	return {
		from: Math.min(...marks.map((mark) => mark.from)),
		to: Math.max(...marks.map((mark) => mark.to)),
	};
}

const UNBROKEN_MARKS = new Set(["link", "inlineCode"]);

function visibleTextOf(block: PMNode, start: number): VisibleText {
	const visible: VisibleText = { text: "", ends: [], spans: [] };
	const open = new Map<Mark, VisibleText["spans"][number]>();
	block.forEach((node, offset) => {
		const from = visible.ends.length;
		const pos = start + offset;
		const text = node.type.name === "hardbreak" ? "\n" : (node.text ?? "");
		visible.text += text;
		for (let unit = 1; unit <= text.length; unit++)
			visible.ends.push(pos + unit);
		for (const mark of open.keys())
			if (!mark.isInSet(node.marks)) open.delete(mark);
		for (const mark of node.marks) {
			if (!UNBROKEN_MARKS.has(mark.type.name)) continue;
			const known = [...open].find(([one]) => one.eq(mark))?.[1];
			const span = known ?? { from, to: from, end: pos };
			span.to = visible.ends.length;
			span.end = pos + node.nodeSize;
			if (known) continue;
			open.set(mark, span);
			visible.spans.push(span);
		}
	});
	return visible;
}

export function metaphorFlagPlace(
	doc: PMNode,
	mark: WritingMark,
): number | null {
	const range = markLocator(textRunsOf(doc))(mark);
	if (!range) return null;
	const $end = doc.resolve(range.to);
	if (!$end.parent.isTextblock || $end.parent.type.spec.code) return null;
	const visible = visibleTextOf($end.parent, $end.start());
	const place = placesAfter(visible, countUpTo(visible, range.to)).find(
		({ count }) =>
			!visible.spans.some(({ from, to }) => from < count && count < to),
	);
	return place?.end ?? null;
}
