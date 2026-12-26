import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

import {
	type CheckMark,
	type CheckSurface,
	type Correction,
	cardAnchor,
	checkClass,
	checkPicker,
	nextMark,
	pickableAt,
	type TextRange,
} from "@/lib/editor/checks";
import { rangeOfShown } from "@/lib/markdown/same-range";
import { charactersShown } from "@/lib/markdown/visible-text";
import type { Issue } from "@/lib/proofing/types";

const setChecks = StateEffect.define<readonly Issue[]>();
const dropCheck = StateEffect.define<string>();

const checksField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(marks, transaction) {
		let next = marks.map(transaction.changes);
		const { doc } = transaction.state;
		for (const effect of transaction.effects) {
			if (effect.is(dropCheck))
				next = next.update({
					filter: (_from, _to, mark) =>
						(mark.spec.issue as Issue).id !== effect.value,
				});
			if (!effect.is(setChecks)) continue;
			next = Decoration.set(
				effect.value
					.filter((issue) => issue.from < issue.to)
					.map((issue) =>
						Decoration.mark({
							class: checkClass(issue),
							issue,
							after: doc.sliceString(issue.to, issue.to + 1),
						}).range(issue.from, issue.to),
					),
				true,
			);
		}
		return next;
	},
	provide: (field) => EditorView.decorations.from(field),
});

type FoundMark = CheckMark & { after: string };

function marksIn(view: EditorView): FoundMark[] {
	const marks: FoundMark[] = [];
	const cursor = view.state.field(checksField).iter();
	while (cursor.value) {
		marks.push({
			issue: cursor.value.spec.issue as Issue,
			after: cursor.value.spec.after as string,
			from: cursor.from,
			to: cursor.to,
		});
		cursor.next();
	}
	return marks;
}

export function checksExtension(): Extension {
	const picker = checkPicker<EditorView>(
		(view, point) => {
			const pos = view.posAtCoords(point);
			return pos === null ? null : pickableAt(marksIn(view), pos);
		},
		(view) => !view.state.selection.main.empty,
	);
	return [
		checksField,
		EditorView.domEventHandlers({
			click: (event, view) => picker.click(view, event),
			mousemove: (event, view) => picker.mousemove(view, event),
			mousedown: picker.cancel,
			mouseleave: picker.cancel,
			keydown: picker.cancel,
		}),
	];
}

export function codeMirrorChecks(
	getView: () => EditorView | null,
): CheckSurface {
	const find = (view: EditorView, id: string) =>
		marksIn(view).find((mark) => mark.issue.id === id);

	const changeFor = (
		{ state }: EditorView,
		mark: FoundMark | undefined,
		{ issue, fix }: Correction,
	) => {
		if (!mark || state.sliceDoc(mark.from, mark.to) !== issue.text) return null;
		const edit = fix.edit ?? fix;
		const from = mark.from + edit.from - issue.from;
		const to = mark.from + edit.to - issue.from;
		if (from < 0 || to > state.doc.length) return null;
		if (from === to && state.sliceDoc(mark.to, mark.to + 1) !== mark.after)
			return null;
		if (from < mark.from && state.sliceDoc(from, mark.from) !== " ")
			return null;
		return { from, to, insert: edit.text };
	};

	const replaceAll = (corrections: readonly Correction[]): string[] => {
		const view = getView();
		if (!view || view.state.readOnly) return [];
		const marks = new Map(marksIn(view).map((mark) => [mark.issue.id, mark]));
		const accepted: { id: string; from: number; to: number; insert: string }[] =
			[];
		for (const correction of corrections) {
			const { id } = correction.issue;
			const change = changeFor(view, marks.get(id), correction);
			if (
				change &&
				!accepted.some(({ from, to }) => change.from < to && from < change.to)
			)
				accepted.push({ id, ...change });
		}
		const first = accepted.toSorted((a, b) => a.from - b.from)[0];
		if (!first) return [];
		view.dispatch({
			changes: accepted.map(({ from, to, insert }) => ({ from, to, insert })),
			selection: { anchor: first.from + first.insert.length },
			effects: accepted.map(({ id }) => dropCheck.of(id)),
			userEvent: "input",
			scrollIntoView: true,
		});
		return accepted.map(({ id }) => id);
	};

	return {
		read() {
			const view = getView();
			if (!view) return null;
			const { doc } = view.state;
			return {
				markdown: doc.toString(),
				show(issues) {
					if (getView() !== view || view.state.doc !== doc) return false;
					view.dispatch({ effects: setChecks.of(issues) });
					return true;
				},
			};
		},
		clear() {
			getView()?.dispatch({ effects: setChecks.of([]) });
		},
		replace: (issue, fix) => replaceAll([{ issue, fix }]).length > 0,
		replaceAll,
		reveal(id, select = false) {
			const view = getView();
			const mark = view && find(view, id);
			if (!view || !mark) return false;
			view.dispatch({
				selection: { anchor: mark.from, head: select ? mark.to : mark.from },
				effects: EditorView.scrollIntoView(mark.from, { y: "center" }),
			});
			return true;
		},
		rangeIn(id, markdown) {
			const view = getView();
			const mark = view && find(view, id);
			if (!view || !mark) return null;
			const { from, to } = mark;
			const text = view.state.doc.toString();
			if (text === markdown) return { from, to };
			const shown = charactersShown(text);
			const read = (isIn: (character: TextRange) => boolean) =>
				shown
					.filter(isIn)
					.map(({ text }) => text)
					.join("");
			return rangeOfShown(markdown, {
				before: read((one) => one.to <= from),
				selected: read((one) => one.from < to && one.to > from),
				after: read((one) => one.from >= to),
			});
		},
		rect(id) {
			const view = getView();
			const mark = view && find(view, id);
			if (!view || !mark) return null;
			const start = view.coordsAtPos(mark.from, 1);
			const end = view.coordsAtPos(mark.to, -1);
			return start && cardAnchor(start, end ?? start);
		},
		element: () => getView()?.dom ?? null,
		next(among) {
			const view = getView();
			if (!view) return null;
			return nextMark(marksIn(view), view.state.selection.main.head, among);
		},
	};
}
