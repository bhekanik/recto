export type Searchable = {
	label: string;
	aliases?: string[];
	section?: string;
	kind: "command" | "document" | "heading";
};

const LABEL_START = 10;
const LABEL_WORD = 8;
const ALIAS_WORD = 5;
const SECTION_WORD = 2;
const DOCUMENT_PENALTY = 1;
const WHOLE_PHRASE = 6;

function words(text: string): string[] {
	return text
		.toLowerCase()
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
}

function phrase(text: string): string {
	return words(text).join(" ");
}

function termScore(term: string, item: Searchable): number {
	const label = words(item.label);
	const at = label.findIndex((word) => word.startsWith(term));
	if (at === 0) return LABEL_START;
	if (at > 0) return LABEL_WORD;
	const starts = (text: string) => words(text).some((w) => w.startsWith(term));
	if (item.aliases?.some(starts)) return ALIAS_WORD;
	if (item.section && starts(item.section)) return SECTION_WORD;
	return 0;
}

export function searchScore(query: string, item: Searchable): number {
	const terms = words(query);
	if (terms.length === 0) return 0;
	let total = 0;
	for (const term of terms) {
		const score = termScore(term, item);
		if (score === 0) return 0;
		total += score;
	}
	const whole = phrase(query);
	const exact =
		` ${phrase(item.label)}`.includes(` ${whole}`) ||
		item.aliases?.some((alias) => phrase(alias) === whole);
	return (
		total / terms.length +
		(exact ? WHOLE_PHRASE : 0) -
		(item.kind === "document" ? DOCUMENT_PENALTY : 0)
	);
}

export function rankMatches<T extends Searchable>(
	query: string,
	items: T[],
	limit = 40,
): T[] {
	return items
		.map((item, index) => ({ item, index, score: searchScore(query, item) }))
		.filter((entry) => entry.score > 0)
		.sort((a, b) => b.score - a.score || a.index - b.index)
		.slice(0, limit)
		.map((entry) => entry.item);
}
