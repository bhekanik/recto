/** `side` 1 stays with the words after it, and -1 with the words before it. */
export type HeldPlace = {
	at: number;
	readonly side: -1 | 1;
	readonly release: () => void;
};

/** Places in one editor's text that stay beside the same words as it changes. */
export class HeldPlaces {
	private readonly held = new Set<HeldPlace>();

	hold(at: number, side: HeldPlace["side"] = -1): HeldPlace {
		const place = { at, side, release: () => void this.held.delete(place) };
		this.held.add(place);
		return place;
	}

	/** `map` gives null for a place whose words are gone. */
	move(map: (at: number, side: HeldPlace["side"]) => number | null): void {
		for (const place of this.held) {
			const at = map(place.at, place.side);
			if (at === null) place.release();
			else place.at = at;
		}
	}

	/** Where the place is now. Null when it is gone or not held here. */
	find(place: HeldPlace): number | null {
		return this.held.has(place) ? place.at : null;
	}

	releaseAll(): void {
		this.held.clear();
	}
}
