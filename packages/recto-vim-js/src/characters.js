import {
	clusterEnd,
	clusterStart,
	nextCluster,
	previousCluster,
} from "./grapheme.js";
import { Pos } from "./pos.js";

/**
 * Teach the vim core that a character is a grapheme cluster. The native bundle
 * and the web editor (`lib/editor/codemirror/editor.tsx`) both install this, so
 * the two count characters the same way.
 *
 * @param {any} Vim the core's API object
 * @param {(cm: any) => void} newlineAndIndent the adapter's own command
 */
export function countWholeCharacters(Vim, newlineAndIndent) {
	/**
	 * `h`, `l`, `x`, `X`, `s`, `~`, `dl`, `dh` and every count on them, stepping by
	 * grapheme cluster instead of by code point.
	 *
	 * Upstream's `moveByCharacters` is `new Pos(cur.line, cur.ch +/- repeat)` — plain
	 * arithmetic on UTF-16 offsets. That is what severs ZWJ families and orphans
	 * skin-tone modifiers: the resulting position lands inside a cluster and the
	 * operator then deletes up to it. Replacing the motion through
	 * `Vim.defineMotion` — a documented upstream extension point — fixes the whole
	 * family of commands at the source, so operators, dot-repeat, macros and counts
	 * all inherit it without a single upstream line being edited.
	 *
	 * Out-of-range results are produced deliberately, exactly as upstream does: `3l`
	 * on a two-character line returns ch 3 and `clipCursorToContent` clamps it. The
	 * cluster steppers keep counting past both ends for that reason.
	 *
	 * On an emoji of one surrogate pair, upstream's `v` leaves its selection between
	 * the two halves and hands the motion the place after it. The step starts from
	 * the emoji.
	 */
	Vim.defineMotion("moveByCharacters", (cm, head, motionArgs, vim) => {
		const repeat = motionArgs.repeat;
		if (!Number.isFinite(repeat)) {
			// Preserve upstream behaviour (NaN in, NaN out) rather than inventing a
			// default that would silently move the cursor somewhere plausible.
			const ch = motionArgs.forward ? head.ch + repeat : head.ch - repeat;
			return new Pos(head.line, ch);
		}
		const line = cm.getLine(head.line);
		const step = motionArgs.forward ? nextCluster : previousCluster;
		const selected = vim.visualMode ? vim.sel.head.ch : head.ch;
		let ch = clusterStart(line, Math.min(head.ch, selected));
		for (let n = repeat; n > 0; n--) ch = step(line, ch);
		return new Pos(head.line, ch);
	});

	/**
	 * `r` — replace each character in the range with the typed one, counting
	 * grapheme clusters rather than code units.
	 *
	 * Overridden rather than clamped after the fact. Upstream computes the range as
	 * `curStart.ch + repeat` and then puts the caret at `curEnd - 1`, both in code
	 * units. Widening the range in `_applyEdit` fixed the *text* — `r-` on an emoji
	 * family produced `a-b` — but left the caret one position past the replacement,
	 * because `curEnd` was still the position upstream asked for rather than the one
	 * that was replaced. There is no way to map that back afterwards: "one character
	 * before the end" is character arithmetic, not an offset mapping. Doing the
	 * whole action in cluster terms is the only version that is right about both.
	 *
	 * Everything else follows upstream: the count clamps to the end of the line
	 * rather than refusing (which is what the web lens does), `r<CR>` deletes the
	 * range and opens a line, visual mode replaces the selection and exits, and
	 * visual block expands tabs first.
	 */
	Vim.defineAction("replace", (cm, actionArgs, vim) => {
		if (vim.visualMode) selectWholeCharacters(cm);
		const replaceWith = actionArgs.selectedCharacter || "";
		const selections = cm.listSelections();
		let curStart;
		let curEnd;

		if (vim.visualMode) {
			curStart = cm.getCursor("start");
			curEnd = cm.getCursor("end");
		} else {
			curStart = cm.getCursor();
			const line = cm.getLine(curStart.line);
			let ch = curStart.ch;
			for (let n = actionArgs.repeat || 1; n > 0 && ch < line.length; n--) {
				ch = nextCluster(line, ch);
			}
			curEnd = new Pos(curStart.line, Math.min(ch, line.length));
		}

		if (replaceWith === "\n") {
			if (!vim.visualMode) cm.replaceRange("", curStart, curEnd);
			newlineAndIndent(cm);
			return;
		}

		const replacement = replaceClusters(
			cm.getRange(curStart, curEnd),
			replaceWith,
		);
		if (vim.visualBlock) {
			const spaces = " ".repeat(cm.getOption("tabSize") || 4);
			cm.replaceSelections(
				cm
					.getSelections()
					.map((piece) =>
						replaceClusters(piece.replace(/\t/g, spaces), replaceWith),
					),
			);
		} else cm.replaceRange(replacement, curStart, curEnd);

		if (vim.visualMode) {
			const first = selections[0];
			const before =
				first.anchor.line < first.head.line ||
				(first.anchor.line === first.head.line &&
					first.anchor.ch <= first.head.ch);
			cm.setCursor(before ? first.anchor : first.head);
			Vim.exitVisualMode(cm, false);
		} else {
			// Vim leaves the caret on the last character it replaced, not after it.
			const start = cm.indexFromPos(curStart);
			cm.setCursor(
				cm.posFromIndex(
					replacement.length > 0
						? clusterStart(cm.getValue(), start + replacement.length - 1)
						: start,
				),
			);
		}
	});

	Vim.defineAction("toggleVisualBlock", function (cm, actionArgs, vim) {
		this.toggleVisualMode(cm, actionArgs, vim);
		if (!vim.visualBlock) return;
		const { head } = vim.sel;
		const start = startOf(cm, head);
		if (start.ch === head.ch) return;
		vim.sel.head = start;
		vim.visualBlock = false;
		this.toggleVisualMode(cm, actionArgs, vim);
	});
	for (const keys of ["<C-v>", "<C-q>"]) {
		Vim.mapCommand(keys, "action", "toggleVisualBlock", { blockwise: true });
	}

	/**
	 * `p`, `P`, `]p` and `[p` are upstream's. A block paste moves the cursor to a
	 * column and selects that column in every row before it writes. Snapped to a
	 * whole character, the two columns differ and the paste writes over the text
	 * between them, so the adapters leave the cursor alone until it is done.
	 */
	Vim.defineAction("pasteAroundCharacters", function (cm, actionArgs, vim) {
		const continuePaste = (cm, args, vim, text, register) => {
			pasting.add(cm);
			try {
				this.continuePaste(cm, args, vim, text, register);
			} finally {
				pasting.delete(cm);
				if (text) cm.setCursor(cm.getCursor());
			}
		};
		if (vim.visualMode) selectWholeCharacters(cm);
		this.paste.call({ ...this, continuePaste }, cm, actionArgs, vim);
	});
	for (const [keys, place] of [
		["p", { after: true }],
		["P", { after: false }],
		["]p", { after: true, matchIndent: true }],
		["[p", { after: false, matchIndent: true }],
	]) {
		const args = { ...place, isEdit: true };
		Vim.mapCommand(keys, "action", "pasteAroundCharacters", args, {
			isEdit: true,
		});
	}

	/**
	 * `T`, `;` and `,` — upstream stops one code unit after the character it
	 * found, which is inside an accented letter. They stop after all of it.
	 */
	for (const name of ["moveTillCharacter", "repeatLastCharacterSearch"]) {
		Vim.defineMotion(`${name}Whole`, function (cm, head, motionArgs) {
			const place = this[name](cm, head, motionArgs);
			if (!place || place.ch >= head.ch) return place;
			return new Pos(place.line, clusterEnd(cm.getLine(place.line), place.ch));
		});
	}
	Vim.mapCommand("T<character>", "motion", "moveTillCharacterWhole", {
		forward: false,
	});
	Vim.mapCommand(";", "motion", "repeatLastCharacterSearchWhole", {
		forward: true,
	});
	Vim.mapCommand(",", "motion", "repeatLastCharacterSearchWhole", {
		forward: false,
	});

	/**
	 * Visual mode keeps upstream's own selection, which can end inside a
	 * character. Its operators take the whole of the characters at both ends.
	 *
	 * On an emoji of one surrogate pair, upstream moves the end of a selection in
	 * one row onto the next character. `lastSel` still has the right distance. A
	 * repeat uses it too, so one character has the distance 0.
	 */
	Vim.defineOperator(
		"operateOnCharacters",
		function (cm, args, ranges, oldAnchor, newHead) {
			const [{ anchor, head }] = ranges;
			const { lastSel } = args;
			const isInRow =
				ranges.length === 1 && anchor.line === head.line && !args.linewise;
			const end = isInRow
				? Math.min(anchor.ch, head.ch) +
					Math.abs(lastSel.head.ch - lastSel.anchor.ch) +
					1
				: Number.POSITIVE_INFINITY;
			selectWholeCharacters(cm, end);
			if (isInRow && isOneCharacter(cm))
				args.lastSel = { ...lastSel, head: lastSel.anchor };
			const whole = ranges.map((range) => wholeRange(cm, range, end));
			return this[args.operator](cm, args, whole, oldAnchor, newHead);
		},
	);
	for (const [keys, operator, args] of [
		["d", "delete"],
		["x", "delete"],
		["<Del>", "delete"],
		["D", "delete", { linewise: true }],
		["c", "change"],
		["s", "change"],
		["C", "change", { linewise: true }],
		["y", "yank"],
		["Y", "yank", { linewise: true }],
		["~", "changeCase"],
		["g~", "changeCase"],
		["u", "changeCase", { toLower: true }],
		["gu", "changeCase", { toLower: true }],
		["U", "changeCase", { toLower: false }],
		["gU", "changeCase", { toLower: false }],
		["g?", "rot13"],
		[">", "indent", { indentRight: true }],
		["<", "indent", { indentRight: false }],
	]) {
		const operatorArgs = { ...args, operator };
		Vim.mapCommand(keys, "operator", "operateOnCharacters", operatorArgs, {
			context: "visual",
		});
	}
	const visualLine = { visualLine: true };
	Vim.mapCommand("X", "operatorMotion", "", visualLine, {
		operator: "operateOnCharacters",
		operatorArgs: { operator: "delete" },
		context: "visual",
	});

	/**
	 * In visual mode upstream ends a text object one code unit before its end, and
	 * then steps out of an emoji onto the next character. `o` does the same. Both
	 * go to the start of the character. A second object starts after all of it.
	 * Upstream starts an object on an accent when the letter ends a word, so the
	 * start goes forward and leaves that letter out.
	 */
	Vim.defineMotion("selectTextObject", function (cm, head, motionArgs, vim) {
		const isLinewise = vim.visualLine;
		if (!isLinewise && !isOneCharacter(cm)) selectWholeCharacters(cm);
		const ends = this.textObjectManipulation(cm, head, motionArgs, vim);
		if (isLinewise || !ends) return ends;
		const [anchor, last] = ends;
		const from = isBefore(last, anchor) ? startOf : endOf;
		return [from(cm, anchor), startOf(cm, last)];
	});
	for (const [keys, args] of [
		["a<register>", undefined],
		["i<register>", { textObjectInner: true }],
	]) {
		Vim.mapCommand(keys, "motion", "selectTextObject", args, {
			context: "visual",
		});
	}
	Vim.defineMotion("moveToOtherEnd", function (cm, head, motionArgs, vim) {
		const ends = this.moveToOtherHighlightedEnd(cm, head, motionArgs, vim);
		return isInRows(cm) ? ends : ends.map((end) => startOf(cm, end));
	});
	Vim.mapCommand("o", "motion", "moveToOtherEnd", undefined, {
		context: "visual",
	});

	Vim.defineAction("insertAtTextStart", function (cm, actionArgs, vim) {
		const { line } = cm.getCursor("head");
		const head = new Pos(line, cm.getLine(line).search(/\S|$/));
		this.enterInsertMode(cm, { ...actionArgs, head }, vim);
	});
	Vim.mapCommand("I", "action", "insertAtTextStart", undefined, {
		isEdit: true,
		context: "normal",
	});
}

/** Half an emoji or a flag, or a mark or a vowel without its letter. */
const isPart = (text = "") =>
	/^(?:\u200d|[\p{M}\p{Emoji_Modifier}\u1160-\u11ff\udc00-\udfff]|\p{RI}$)|[\ud800-\udbff]$/u.test(
		text,
	);

const startOf = (cm, { line, ch }) =>
	new Pos(line, clusterStart(cm.getLine(line), ch));
const endOf = (cm, { line, ch }) =>
	new Pos(line, clusterEnd(cm.getLine(line), ch));
const isBefore = (one, other) =>
	one.line < other.line || (one.line === other.line && one.ch < other.ch);

function isInRows(cm) {
	const { visualBlock, sel } = cm.state.vim;
	return visualBlock && sel.anchor.line !== sel.head.line;
}

/**
 * `range` with the whole of the characters at both ends, and none after `end`.
 * The columns of a block count code units, so in a block of several rows an edge
 * can fall inside a character. A row takes only those that start in the block.
 */
function wholeRange(cm, { anchor, head }, end) {
	const first = (place) => (isInRows(cm) ? endOf : startOf)(cm, place);
	const last = ({ line, ch }) => endOf(cm, { line, ch: Math.min(ch, end) });
	return isBefore(head, anchor)
		? { anchor: last(anchor), head: first(head) }
		: { anchor: first(anchor), head: last(head) };
}

function selectWholeCharacters(cm, end = Number.POSITIVE_INFINITY) {
	const ranges = cm.listSelections();
	const { line, ch } = cm.getCursor("head");
	const main = ranges.findIndex(
		({ head }) => head.line === line && head.ch === ch,
	);
	cm.setSelections(
		ranges.map((range) => wholeRange(cm, range, end)),
		main,
	);
}

function isOneCharacter(cm) {
	const { line, ch } = cm.getCursor("start");
	const end = cm.getCursor("end");
	return (
		cm.listSelections().length === 1 &&
		line === end.line &&
		nextCluster(cm.getLine(line), ch) >= end.ch
	);
}

const pasting = new WeakSet();

/** @param {any} cm */
export const isPasting = (cm) => pasting.has(cm);

/**
 * Make every search of `adapter` match whole characters: a match that starts or
 * ends inside one is no match. Only a match without groups that ends inside a
 * character takes all of it, so `:s/./X/` replaces an emoji.
 *
 * @param {any} adapter the prototype of the editor the vim core drives
 */
export function matchWholeCharacters(adapter) {
	const { getSearchCursor, replaceRange } = adapter;
	adapter.getSearchCursor = function (query, pos) {
		let cursor = getSearchCursor.call(this, query, pos);
		let found = null;
		return {
			findNext() {
				return this.find(false);
			},
			findPrevious() {
				return this.find(true);
			},
			find: (back) => {
				found = null;
				while (!found && cursor.find(back)) {
					const from = cursor.from();
					const to = cursor.to();
					const line = this.getLine(to.line);
					const end = clusterEnd(line, to.ch);
					const isWide = end !== to.ch;
					if (clusterStart(this.getLine(from.line), from.ch) !== from.ch)
						continue;
					const [, ...groups] = cursor.match;
					if (groups.length > 0 && (isWide || groups.some(isPart))) continue;
					found = {
						from,
						to: isWide ? new Pos(to.line, end) : to,
						match: isWide
							? [cursor.match[0] + line.slice(to.ch, end)]
							: cursor.match,
						isWide,
					};
				}
				return found?.match;
			},
			from: () => found?.from,
			to: () => found?.to,
			replace: (text) => {
				if (!found) return;
				if (!found.isWide) {
					cursor.replace(text);
					found.to = cursor.to();
					return;
				}
				const start = this.indexFromPos(found.from);
				replaceRange.call(this, text, found.from, found.to);
				found.to = this.posFromIndex(start + text.length);
				cursor = getSearchCursor.call(this, query, found.to);
			},
			get match() {
				return found?.match;
			},
		};
	};
}

/**
 * One `replaceWith` per grapheme cluster, line endings left alone — `r` never
 * replaces a newline (`r<CR>` is the separate case above).
 *
 * @param {string} text @param {string} replaceWith
 */
function replaceClusters(text, replaceWith) {
	let out = "";
	let at = 0;
	while (at < text.length) {
		const end = nextCluster(text, at);
		const cluster = text.slice(at, end);
		out += /^(\r\n|\n|\r)$/.test(cluster) ? cluster : replaceWith;
		at = end;
	}
	return out;
}
