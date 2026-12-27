/** `side` 1 stays with the words after it, and -1 with the words before it. */
export type HeldPlace = { at: number | null; readonly side: -1 | 1 };

/** Places in one editor's text that stay beside the same words as it changes. */
export class HeldPlaces {
	private readonly held = new Set<HeldPlace>();

	hold(at: number, side: HeldPlace["side"] = -1): HeldPlace {
		const place = { at, side };
		this.held.add(place);
		return place;
	}

	/** `map` gives null for a place whose words are gone. */
	move(map: (at: number, side: HeldPlace["side"]) => number | null): void {
		for (const place of this.held)
			if (place.at !== null) place.at = map(place.at, place.side);
	}

	/** Where the place is now, once. Null when it is gone or not held here. */
	take(place: HeldPlace): number | null {
		return this.held.delete(place) ? place.at : null;
	}
}
