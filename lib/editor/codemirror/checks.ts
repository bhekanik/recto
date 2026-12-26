import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

import {
	type CheckMark,
	type CheckSurface,
	checkClass,
	nextMark,
	pickableAt,
	pickCheck,
} from "@/lib/editor/checks";
import type { Issue } from "@/lib/proofing/types";

const setChecks = StateEffect.define<readonly Issue[]>();
const dropCheck = StateEffect.define<string>();

const checksField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(marks, transaction) {
		let next = marks.map(transaction.changes);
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
						Decoration.mark({ class: checkClass(issue), issue }).range(
							issue.from,
							issue.to,
						),
					),
				true,
			);
		}
		return next;
	},
	provide: (field) => EditorView.decorations.from(field),
});

function marksIn(view: EditorView): CheckMark[] {
	const marks: CheckMark[] = [];
	const cursor = view.state.field(checksField).iter();
	while (cursor.value) {
		marks.push({
			issue: cursor.value.spec.issue as Issue,
			from: cursor.from,
			to: cursor.to,
		});
		cursor.next();
	}
	return marks;
}

export function checksExtension(): Extension {
	return [
		checksField,
		EditorView.domEventHandlers({
			click(event, view) {
				if (event.button !== 0 || !view.state.selection.main.empty)
					return false;
				const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
				const id = pos === null ? null : pickableAt(marksIn(view), pos);
				if (id) pickCheck(id);
				return false;
			},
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
			const from = mark.from + fix.from - issue.from;
			const to = mark.from + fix.to - issue.from;
			if (from < 0 || to > view.state.doc.length) return false;
			if (from < mark.from && view.state.sliceDoc(from, mark.from) !== " ")
				return false;
			view.dispatch({
				changes: { from, to, insert: fix.text },
				selection: { anchor: from + fix.text.length },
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
			if (!start) return null;
			const sameLine = end && Math.abs(end.top - start.top) < 2;
			return new DOMRect(
				start.left,
				start.top,
				sameLine ? Math.max(1, end.right - start.left) : 1,
				start.bottom - start.top,
			);
		},
		element: () => getView()?.dom ?? null,
		next(after) {
			const view = getView();
			if (!view) return null;
			return nextMark(marksIn(view), view.state.selection.main.head, after);
		},
	};
}
