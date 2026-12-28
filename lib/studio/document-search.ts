export const SEARCH_BATCH_SIZE = 64;

const ACCENTED_TOKEN_LIMIT = 65_536;
const WORD_TOKEN = /[\p{L}\p{M}\p{N}_]+/gu;

function isAscii(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) > 0x7f) return false;
	}
	return true;
}

export function foldSearchText(text: string): string {
	if (isAscii(text)) return text.toLowerCase();
	return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function extractAccentedTokens(
	title: string,
	markdown: string,
	maxChars = ACCENTED_TOKEN_LIMIT,
): { tokens: string; overflow: boolean } {
	if (isAscii(title) && isAscii(markdown)) {
		return { tokens: "", overflow: false };
	}
	const tokens = new Set<string>();
	let length = 0;
	for (const source of [title, markdown]) {
		if (isAscii(source)) continue;
		for (const match of source.matchAll(WORD_TOKEN)) {
			const raw = match[0];
			if (isAscii(raw)) continue;
			const folded = foldSearchText(raw);
			if (!folded || folded === raw.toLowerCase() || tokens.has(folded)) {
				continue;
			}
			const added = length === 0 ? folded.length : folded.length + 1;
			if (length + added > maxChars) {
				return { tokens: "", overflow: true };
			}
			tokens.add(folded);
			length += added;
		}
	}
	return { tokens: [...tokens].join(" "), overflow: false };
}

export function searchWords(query: string): string[] {
	return [...new Set(foldSearchText(query).split(/\s+/).filter(Boolean))];
}

export function documentMatcher(query: string) {
	const words = searchWords(query);
	if (words.length === 0) return () => false;
	return (title: string, markdown = "") => {
		const name = foldSearchText(title);
		const missing = words.filter((word) => !name.includes(word));
		if (missing.length === 0) return true;
		if (!markdown) return false;
		const body = foldSearchText(markdown);
		return missing.every((word) => body.includes(word));
	};
}
