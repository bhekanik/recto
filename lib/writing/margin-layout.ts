export const MIN_GUTTER = 280;
export const MAX_MARGIN_WIDTH = 340;
export const MARGIN_CONNECTOR = 24;
export const MARGIN_EDGE = 16;
export const NOTE_GAP = 10;
export const COLLAPSE_AFTER = 220;
export const CONNECTOR_Y = 14;

export type MarginNoteInput = {
	id: number;
	anchor: number;
	height: number;
	compactHeight: number;
};

export type MarginPlacement = {
	id: number;
	top: number;
	anchor: number;
	condensed: boolean;
	elbow: number;
};

export type MarginLayoutOptions = {
	openId: number | null;
	minTop: number;
	maxBottom: number;
};

export function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), Math.max(min, max));
}

export function layoutMargin(
	notes: readonly MarginNoteInput[],
	options: MarginLayoutOptions,
): MarginPlacement[] {
	if (notes.length === 0) return [];
	const sorted = notes.toSorted((a, b) => a.anchor - b.anchor || a.id - b.id);
	const { openId, minTop, maxBottom } = options;
	const openIndex =
		openId === null ? -1 : sorted.findIndex((note) => note.id === openId);

	if (openIndex === -1) {
		let prevBottom = minTop - NOTE_GAP;
		return sorted.map((note) => {
			const idealTop = note.anchor - CONNECTOR_Y;
			const top = Math.max(idealTop, prevBottom + NOTE_GAP);
			const condensed = top - idealTop > COLLAPSE_AFTER;
			const height = condensed ? note.compactHeight : note.height;
			prevBottom = top + height;
			return {
				id: note.id,
				top,
				anchor: note.anchor,
				condensed,
				elbow: top + CONNECTOR_Y - note.anchor,
			};
		});
	}

	const openNote = sorted[openIndex];
	if (!openNote) return [];
	const openIdeal = openNote.anchor - CONNECTOR_Y;
	const openTop = clamp(openIdeal, minTop, maxBottom - openNote.height);
	const results = new Array<MarginPlacement>(sorted.length);
	results[openIndex] = {
		id: openNote.id,
		top: openTop,
		anchor: openNote.anchor,
		condensed: false,
		elbow: openTop + CONNECTOR_Y - openNote.anchor,
	};

	let nextTop = openTop;
	for (let i = openIndex - 1; i >= 0; i--) {
		const note = sorted[i];
		if (!note) continue;
		const idealTop = note.anchor - CONNECTOR_Y;
		let top = Math.min(idealTop, nextTop - NOTE_GAP - note.height);
		const condensed = idealTop - top > COLLAPSE_AFTER;
		if (condensed) {
			top = Math.min(idealTop, nextTop - NOTE_GAP - note.compactHeight);
		}
		results[i] = {
			id: note.id,
			top,
			anchor: note.anchor,
			condensed,
			elbow: top + CONNECTOR_Y - note.anchor,
		};
		nextTop = top;
	}

	let prevBottom = openTop + openNote.height;
	for (let i = openIndex + 1; i < sorted.length; i++) {
		const note = sorted[i];
		if (!note) continue;
		const idealTop = note.anchor - CONNECTOR_Y;
		const top = Math.max(idealTop, prevBottom + NOTE_GAP);
		const condensed = top - idealTop > COLLAPSE_AFTER;
		const height = condensed ? note.compactHeight : note.height;
		results[i] = {
			id: note.id,
			top,
			anchor: note.anchor,
			condensed,
			elbow: top + CONNECTOR_Y - note.anchor,
		};
		prevBottom = top + height;
	}

	return results;
}
