export const SEARCH_BATCH_SIZE = 64;

function fold(text: string) {
	return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function searchWords(query: string): string[] {
	return [...new Set(fold(query).split(/\s+/).filter(Boolean))];
}

export function documentMatcher(query: string) {
	const words = searchWords(query);
	if (words.length === 0) return () => false;
	return (title: string, markdown = "") => {
		const name = fold(title);
		const body = fold(markdown);
		return words.every((word) => name.includes(word) || body.includes(word));
	};
}
