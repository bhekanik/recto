import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

import {
	type CheckMark,
	type CheckSurface,
	cardAnchor,
	checkClass,
	checkPicker,
	nextMark,
	pickableAt,
} from "@/lib/editor/checks";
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
		replace(issue, fix) {
			const view = getView();
			const mark = view && find(view, issue.id);
			if (!view || !mark || view.state.readOnly) return false;
			if (view.state.sliceDoc(mark.from, mark.to) !== issue.text) return false;
			const edit = fix.edit ?? fix;
			const from = mark.from + edit.from - issue.from;
			const to = mark.from + edit.to - issue.from;
			if (from < 0 || to > view.state.doc.length) return false;
			if (
				from === to &&
				view.state.sliceDoc(mark.to, mark.to + 1) !== mark.after
			)
				return false;
			if (from < mark.from && view.state.sliceDoc(from, mark.from) !== " ")
				return false;
			view.dispatch({
				changes: { from, to, insert: edit.text },
				selection: { anchor: from + edit.text.length },
				effects: dropCheck.of(issue.id),
				userEvent: "input",
				scrollIntoView: true,
			});
			return true;
		},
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
