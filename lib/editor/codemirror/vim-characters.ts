import { CodeMirror, Vim } from "@replit/codemirror-vim";

import {
	countWholeCharacters,
	isPasting,
	matchWholeCharacters,
} from "@/packages/recto-vim-js/src/characters.js";
import {
	clusterEnd,
	clusterStart,
	nextCluster,
} from "@/packages/recto-vim-js/src/grapheme.js";

type Place = { line: number; ch: number };

/**
 * Vim counts in UTF-16 code units, so a command could cut an emoji or an
 * accented letter in two. The motions, `r`, paste and search are the Mac
 * editor's own; the adapter methods below widen every other place that Vim asks
 * for, as `RectoCM` does on the Mac.
 */
export function keepCharactersWholeInVim(): void {
	countWholeCharacters(Vim, CodeMirror.commands.newlineAndIndent);

	const adapter = CodeMirror.prototype;
	matchWholeCharacters(adapter);
	const { setCursor, setSelections, getRange, replaceRange, replaceSelection } =
		adapter;
	const startOf = (cm: CodeMirror, { line, ch }: Place) =>
		cm.clipPos({ line, ch: clusterStart(cm.getLine(line), ch) });
	const endOf = (cm: CodeMirror, { line, ch }: Place) =>
		cm.clipPos({ line, ch: clusterEnd(cm.getLine(line), ch) });
	const caretAt = (cm: CodeMirror, place: Place) =>
		cm.state.vim?.insertMode || isPasting(cm)
			? endOf(cm, place)
			: startOf(cm, place);
	const wholeRange = (cm: CodeMirror, from: Place, to: Place) => {
		const isPoint = from.line === to.line && from.ch === to.ch;
		return { from: (isPoint ? endOf : startOf)(cm, from), to: endOf(cm, to) };
	};
	const isBefore = (one: Place, other: Place) =>
		one.line < other.line || (one.line === other.line && one.ch < other.ch);

	adapter.setCursor = function (line: number | Place, ch?: number) {
		const place = typeof line === "object" ? line : { line, ch: ch ?? 0 };
		setCursor.call(this, isPasting(this) ? place : caretAt(this, place));
	};
	adapter.setSelections = function (selections, main) {
		if (this.state.vim?.visualMode) {
			setSelections.call(this, selections, main);
			return;
		}
		const whole = selections.map(({ anchor, head }) => {
			if (isBefore(anchor, head))
				return { anchor: startOf(this, anchor), head: endOf(this, head) };
			if (isBefore(head, anchor))
				return { anchor: endOf(this, anchor), head: startOf(this, head) };
			const caret = caretAt(this, head);
			return { anchor: caret, head: caret };
		});
		setSelections.call(this, whole, main);
	};
	adapter.getRange = function (from, to) {
		const range = wholeRange(this, from, to);
		return getRange.call(this, range.from, range.to);
	};
	adapter.replaceRange = function (text, from, to, origin) {
		const range = wholeRange(this, from, to ?? from);
		replaceRange.call(this, text, range.from, range.to, origin);
	};
	adapter.overWriteSelection = function (text) {
		const overwritten = this.listSelections().map(({ anchor, head }) => {
			const isCaret = anchor.line === head.line && anchor.ch === head.ch;
			const line = this.getLine(head.line);
			if (!isCaret || head.ch >= line.length) return { anchor, head };
			const next = { ...head, ch: nextCluster(line, head.ch) };
			return { anchor: startOf(this, anchor), head: next };
		});
		const { mainIndex } = this.cm6.state.selection;
		setSelections.call(this, overwritten, mainIndex);
		replaceSelection.call(this, text);
	};
}
