import type { Mark, Node as PMNode } from "@milkdown/prose/model";
import { Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import {
	Decoration,
	DecorationSet,
	type EditorView,
} from "@milkdown/prose/view";

import {
	type CheckMark,
	type CheckSurface,
	cardAnchor,
	checkClass,
	checkPicker,
	nextMark,
	pickableAt,
} from "@/lib/editor/checks";
import {
	narrowReplacements,
	type Replacement,
} from "@/lib/markdown/safe-replacement";
import { rangeOfShown } from "@/lib/markdown/same-range";
import type { Issue, IssueFix } from "@/lib/proofing/types";

type Run = { at: number; pos: number; length: number };
export type DocumentText = {
	markdown: string;
	start: (offset: number) => number | null;
	end: (offset: number) => number | null;
};

const ALWAYS_ESCAPED = /[\\`*_[\]<>#~|&]/;
const LINE_MARKER = /^(?:[-+=]|\d+[.)])/;

function firstIndex(runs: readonly Run[], isPast: (run: Run) => boolean) {
	let low = 0;
	let high = runs.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		const run = runs[middle];
		if (run && isPast(run)) high = middle;
		else low = middle + 1;
	}
	return low;
}

export function readDocument(doc: PMNode): DocumentText {
	const runs: Run[] = [];
	let markdown = "";

	const map = (text: string, pos: number) => {
		const last = runs.at(-1);
		if (
			last &&
			last.at + last.length === markdown.length &&
			last.pos + last.length === pos
		)
			last.length += text.length;
		else runs.push({ at: markdown.length, pos, length: text.length });
		markdown += text;
	};

	const writeProse = (text: string, pos: number, lineStart: boolean) => {
		const marker = lineStart ? (LINE_MARKER.exec(text)?.[0].length ?? 0) : 0;
		for (let i = 0; i < text.length; i++) {
			const char = text[i] ?? "";
			if (ALWAYS_ESCAPED.test(char) || i === marker - 1) markdown += "\\";
			map(char, pos + i);
		}
	};

	const writeCode = (text: string, pos: number) => {
		markdown += "`";
		map(text.replaceAll("`", " "), pos);
		markdown += "`";
	};

	doc.descendants((node, pos, parent, index) => {
		if (!node.isTextblock) return true;
		if (node.type.spec.code) return false;
		if (markdown) markdown += "\n\n";
		if (node.type.name === "heading")
			markdown += `${"#".repeat(Number(node.attrs.level) || 1)} `;
		else if (
			parent?.type.name.startsWith("table") ||
			(parent?.type.name === "list_item" && index === 0)
		)
			markdown += "- ";

		let lineStart = true;
		node.forEach((child, offset) => {
			const at = pos + 1 + offset;
			if (child.type.name === "html") {
				markdown += String(child.attrs.value);
				return;
			}
			if (child.type.name === "hardbreak") {
				markdown += node.type.name === "heading" ? " " : "\n";
				lineStart = true;
				return;
			}
			if (!child.isText || !child.text) {
				markdown += "`image`";
				lineStart = false;
				return;
			}
			const isCode = child.marks.some((mark) => mark.type.spec.code);
			const isAddress =
				child.marks.some((mark) => mark.type.name === "link") &&
				/^\S+[.:/@]\S+$/.test(child.text);
			if (isCode || isAddress) writeCode(child.text, at);
			else if (lineStart) {
				const indent = child.text.length - child.text.trimStart().length;
				writeProse(child.text.slice(indent), at + indent, true);
			} else writeProse(child.text, at, false);
			lineStart = false;
		});
		return false;
	});

	const at = (offset: number, asEnd: boolean): number | null => {
		const run = asEnd
			? runs[firstIndex(runs, ({ at }) => at >= offset) - 1]
			: runs[firstIndex(runs, ({ at, length }) => at + length > offset)];
		if (!run) return null;
		return asEnd
			? run.pos + Math.min(offset - run.at, run.length)
			: run.pos + Math.max(0, offset - run.at);
	};

	return {
		markdown,
		start: (offset) => at(offset, false),
		end: (offset) => at(offset, true),
	};
}

type Edit = { from: number; to: number; original: string };
type MarkSpec = { issue: Issue; edits: Edit[]; text: string; after: string };

const checksKey = new PluginKey<DecorationSet>("RECTO_CHECKS");

function slice(doc: PMNode, from: number, to: number): string {
	return doc.textBetween(from, to, "\n", "\ufffc");
}

function nextCharacter(doc: PMNode, at: number): string {
	return slice(doc, at, Math.min(at + 1, doc.content.size));
}

type StyledReplacement = Replacement & { marks: readonly Mark[] };

function lostMarks(doc: PMNode, change: StyledReplacement): Mark[] {
	const { from, to, text, marks } = change;
	const kept = [
		...(text ? marks : []),
		...(doc.resolve(from).nodeBefore?.marks ?? []),
		...(doc.resolve(to).nodeAfter?.marks ?? []),
	];
	const lost: Mark[] = [];
	doc.nodesBetween(from, to, (node) => {
		if (node.isText)
			lost.push(...node.marks.filter((mark) => !mark.isInSet(kept)));
	});
	return lost;
}

function styledReplacement(
	doc: PMNode,
	at: number,
	original: string,
	replacement: string,
): StyledReplacement | null {
	const options = narrowReplacements(original, replacement).map(
		({ from, to, text }): StyledReplacement => ({
			from: at + from,
			to: at + to,
			text,
			marks: doc.resolve(at + from).nodeAfter?.marks ?? [],
		}),
	);
	return (
		options.find((option) => lostMarks(doc, option).length === 0) ??
		options.find((option) =>
			lostMarks(doc, option).every((mark) => mark.type.name !== "link"),
		) ??
		null
	);
}

function changeFor(
	doc: PMNode,
	from: number,
	to: number,
	text: string,
): StyledReplacement | null {
	if (from === to) return { from, to, text, marks: doc.resolve(from).marks() };
	const original = slice(doc, from, to);
	if (original.includes("\ufffc")) return null;
	return styledReplacement(doc, from, original, text);
}

function rangeOf(
	text: DocumentText,
	range: { from: number; to: number },
	fix: IssueFix,
): { from: number; to: number } {
	const start = fix.from === fix.to ? text.end(fix.from) : text.start(fix.from);
	const from = start ?? range.from;
	return { from, to: Math.max(from, text.end(fix.to) ?? range.to) };
}

function decorate(
	doc: PMNode,
	text: DocumentText,
	issues: readonly Issue[],
): DecorationSet {
	const decorations = issues.flatMap((issue) => {
		const from = text.start(issue.from);
		const to = text.end(issue.to);
		if (from === null || to === null || from >= to) return [];
		const edits = issue.fixes.map((fix): Edit => {
			const edit = rangeOf(text, { from, to }, fix);
			return {
				from: edit.from - from,
				to: edit.to - from,
				original: slice(doc, edit.from, edit.to),
			};
		});
		const spec: MarkSpec = {
			issue,
			edits,
			text: slice(doc, from, to),
			after: nextCharacter(doc, to),
		};
		return [Decoration.inline(from, to, { class: checkClass(issue) }, spec)];
	});
	return DecorationSet.create(doc, decorations);
}

type FoundMark = CheckMark & Omit<MarkSpec, "issue">;

function marksIn(view: EditorView): FoundMark[] {
	const set = checksKey.getState(view.state) ?? DecorationSet.empty;
	return set
		.find()
		.map((decoration) => {
			const spec = decoration.spec as MarkSpec;
			return { ...spec, from: decoration.from, to: decoration.to };
		})
		.sort((a, b) => a.from - b.from || a.to - b.to);
}

export function checksPlugin(): Plugin<DecorationSet> {
	const picker = checkPicker<EditorView>(
		(view, { x, y }) => {
			const at = view.posAtCoords({ left: x, top: y });
			return at && pickableAt(marksIn(view), at.pos);
		},
		(view) => !view.state.selection.empty,
	);
	return new Plugin<DecorationSet>({
		key: checksKey,
		state: {
			init: () => DecorationSet.empty,
			apply(transaction, marks) {
				const next = transaction.getMeta(checksKey) as
					| DecorationSet
					| undefined;
				return next ?? marks.map(transaction.mapping, transaction.doc);
			},
		},
		props: {
			decorations: (state) => checksKey.getState(state),
			handleDOMEvents: {
				click(view, event) {
					picker.click(view, event);
				},
				mousemove: (view, event) => picker.mousemove(view, event),
				mousedown: picker.cancel,
				mouseleave: picker.cancel,
				keydown: picker.cancel,
			},
		},
	});
}

export function milkdownChecks(getView: () => EditorView | null): CheckSurface {
	const find = (view: EditorView, id: string) =>
		marksIn(view).find((mark) => mark.issue.id === id);

	return {
		read() {
			const view = getView();
			if (!view) return null;
			const { doc } = view.state;
			const text = readDocument(doc);
			return {
				markdown: text.markdown,
				canApply(issue, fix) {
					const from = text.start(issue.from);
					const to = text.end(issue.to);
					if (from === null || to === null || from >= to) return true;
					const edit = rangeOf(text, { from, to }, fix);
					return changeFor(doc, edit.from, edit.to, fix.text) !== null;
				},
				show(issues) {
					if (getView() !== view || !view.state.doc.eq(doc)) return false;
					view.dispatch(
						view.state.tr.setMeta(
							checksKey,
							decorate(view.state.doc, text, issues),
						),
					);
					return true;
				},
			};
		},
		clear() {
			const view = getView();
			view?.dispatch(view.state.tr.setMeta(checksKey, DecorationSet.empty));
		},
		replace(issue, fix) {
			const view = getView();
			const mark = view && find(view, issue.id);
			const edit = mark?.edits[mark.issue.fixes.indexOf(fix)];
			if (!view?.editable || !mark || !edit) return false;
			const from = mark.from + edit.from;
			const to = mark.from + edit.to;
			const { doc, tr } = view.state;
			if (from < 0 || to > doc.content.size) return false;
			if (slice(doc, from, to) !== edit.original) return false;
			if (
				from === to &&
				(slice(doc, mark.from, mark.to) !== mark.text ||
					nextCharacter(doc, mark.to) !== mark.after)
			)
				return false;
			const change = changeFor(doc, from, to, fix.text);
			if (!change) return false;
			if (change.text)
				tr.replaceWith(
					change.from,
					change.to,
					view.state.schema.text(change.text, change.marks),
				);
			else tr.delete(change.from, change.to);
			tr.setSelection(
				TextSelection.create(tr.doc, change.from + change.text.length),
			);
			const marks = (checksKey.getState(view.state) ?? DecorationSet.empty).map(
				tr.mapping,
				tr.doc,
			);
			const fixed = marks.find(
				undefined,
				undefined,
				(spec) => (spec as MarkSpec).issue.id === issue.id,
			);
			tr.setMeta(checksKey, marks.remove(fixed));
			view.dispatch(tr.scrollIntoView());
			return true;
		},
		reveal(id, select = false) {
			const view = getView();
			const mark = view && find(view, id);
			if (!view || !mark) return false;
			const { tr } = view.state;
			tr.setSelection(
				TextSelection.create(tr.doc, mark.from, select ? mark.to : mark.from),
			);
			view.dispatch(tr.scrollIntoView());
			return true;
		},
		rangeIn(id, markdown) {
			const view = getView();
			const mark = view && find(view, id);
			if (!view || !mark) return null;
			const { doc } = view.state;
			return rangeOfShown(markdown, {
				before: doc.textBetween(0, mark.from),
				selected: doc.textBetween(mark.from, mark.to),
				after: doc.textBetween(mark.to, doc.content.size),
			});
		},
		rect(id) {
			const view = getView();
			const mark = view && find(view, id);
			if (!view || !mark) return null;
			const start = view.coordsAtPos(mark.from, 1);
			const end = view.coordsAtPos(mark.to, -1);
			return cardAnchor(start, end);
		},
		element: () => getView()?.dom ?? null,
		next(among) {
			const view = getView();
			if (!view) return null;
			return nextMark(marksIn(view), view.state.selection.head, among);
		},
	};
}
