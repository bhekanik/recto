import {
	type EditorState,
	type Extension,
	StateEffect,
	type StateEffectType,
	StateField,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import type { WritingMark } from "./marks";

/** Push the passages to draw into the running CodeMirror view. */
export const setWritingMarks = StateEffect.define<WritingMark[]>();
/** The Lab's cuts and findings: a layer of their own, pushed by the shell. */
export const setLabMarks = StateEffect.define<WritingMark[]>();

/**
 * Ghosts and alternatives on the source surfaces (raw + vim), where offsets are
 * positions. Display only: marks re-map through edits until the next push.
 */
function markField(effectType: StateEffectType<WritingMark[]>) {
	return StateField.define<DecorationSet>({
		create: () => Decoration.none,
		update(deco, tr) {
			deco = deco.map(tr.changes);
			for (const effect of tr.effects) {
				if (!effect.is(effectType)) continue;
				const length = tr.state.doc.length;
				deco = Decoration.set(
					effect.value
						.filter((mark) => mark.from < mark.to && mark.to <= length)
						.map((mark) => {
							const attributes: Record<string, string> = {};
							if (mark.index !== undefined)
								attributes["data-lab-cut"] = String(mark.index);
							if (mark.group !== undefined)
								attributes["data-metaphor-group"] = String(mark.group);
							return Decoration.mark({
								class: `recto-writing-${mark.kind}`,
								...(Object.keys(attributes).length > 0 ? { attributes } : {}),
							}).range(mark.from, mark.to);
						}),
					true,
				);
			}
			return deco;
		},
		provide: (field) => EditorView.decorations.from(field),
	});
}

const labField = markField(setLabMarks);

export function writingMarksExtension(): Extension {
	return [markField(setWritingMarks), labField];
}

export function currentMetaphor(
	state: EditorState,
): { from: number; to: number } | null {
	const marks = state.field(labField, false);
	let range: { from: number; to: number } | null = null;
	marks?.between(0, state.doc.length, (from, to, mark) => {
		if (mark.spec.class !== "recto-writing-lab-metaphor-current") return;
		range = range
			? {
					from: Math.min(range.from, from),
					to: Math.max(range.to, to),
				}
			: { from, to };
	});
	return range;
}
