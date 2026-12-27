export const SEARCH_BATCH_SIZE = 64;

function fold(text: string) {
	return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function documentMatcher(query: string) {
	const words = [...new Set(fold(query).split(/\s+/).filter(Boolean))];
	return (title: string, markdown = "") => {
		const name = fold(title);
		const body = fold(markdown);
		return words.every((word) => name.includes(word) || body.includes(word));
	};
}
