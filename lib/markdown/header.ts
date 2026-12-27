const RULE_FIRST = /^---[ \t]*[\r\n]/;

const HEADER = /^---[ \t]*[\r\n](?:[\s\S]*?[\r\n])??---[ \t]*(?![^\r\n])/;

export function headerOf(markdown: string): string {
	return HEADER.exec(markdown)?.[0] ?? "";
}

export function hasOpenHeader(markdown: string): boolean {
	return RULE_FIRST.test(markdown) && !HEADER.test(markdown);
}
