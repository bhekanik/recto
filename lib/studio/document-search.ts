export const SEARCH_BATCH_SIZE = 64;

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
