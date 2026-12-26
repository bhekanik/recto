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
	 */
	Vim.defineMotion("moveByCharacters", (cm, head, motionArgs) => {
		const repeat = motionArgs.repeat;
		if (!Number.isFinite(repeat)) {
			// Preserve upstream behaviour (NaN in, NaN out) rather than inventing a
			// default that would silently move the cursor somewhere plausible.
			const ch = motionArgs.forward ? head.ch + repeat : head.ch - repeat;
			return new Pos(head.line, ch);
		}
		const line = cm.getLine(head.line);
		const step = motionArgs.forward ? nextCluster : previousCluster;
		let ch = head.ch;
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

	/**
	 * `p` — upstream counts the character under the cursor as one code unit, so
	 * after an emoji it put the cursor back on the emoji.
	 */
	Vim.defineAction("pasteAfterCharacter", function (cm, actionArgs, vim) {
		const continuePaste = (cm, args, vim, text, register) => {
			const { line, ch } = cm.getCursor();
			const { length } = cm.getLine(line);
			const end = Math.min(nextCluster(cm.getLine(line), ch), length);
			const isWide = !vim.visualMode && end - ch > 1;
			this.continuePaste(cm, args, vim, text, register);
			if (!text || !isWide || register.linewise) return;
			if (register.blockwise || text.includes("\n")) {
				cm.setCursor(new Pos(line, end));
				return;
			}
			const last = end + text.length * (args.repeat || 1) - 1;
			cm.setCursor(new Pos(line, clusterStart(cm.getLine(line), last)));
		};
		this.paste.call({ ...this, continuePaste }, cm, actionArgs, vim);
	});
	Vim.mapCommand(
		"p",
		"action",
		"pasteAfterCharacter",
		{ after: true, isEdit: true },
		{ isEdit: true },
	);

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

/**
 * Make every search of `adapter` match whole characters: a match that ends
 * inside one takes all of it, and one that starts inside a character is not a
 * match. `:s` then never leaves half an emoji or a loose accent.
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
					const end = cursor.to();
					if (clusterStart(this.getLine(from.line), from.ch) !== from.ch)
						continue;
					const ch = clusterEnd(this.getLine(end.line), end.ch);
					const rest = this.getLine(end.line).slice(end.ch, ch);
					const [whole] = cursor.match;
					const match = rest
						? cursor.match.map((part) =>
								part && whole.endsWith(part) ? part + rest : part,
							)
						: cursor.match;
					found = { from, to: new Pos(end.line, ch), match, rest };
				}
				return found?.match;
			},
			from: () => found?.from,
			to: () => found?.to,
			replace: (text) => {
				if (!found) return;
				if (!found.rest) {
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
