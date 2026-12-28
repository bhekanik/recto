import {
	type BinaryModule,
	Dialect,
	type Lint,
	type LintConfig,
	LocalLinter,
	SuggestionKind,
} from "harper.js";
import { visit } from "unist-util-visit";

import { parseBody, splitFrontmatter } from "@/lib/markdown/frontmatter";
import type {
	CheckOptions,
	CorrectnessEngine,
	EnglishVariety,
	FoundIssue,
	IssueCategory,
	IssueFix,
} from "./types";
import { parseDocumentLanguage } from "./variety";

const DIALECTS: Record<EnglishVariety, Dialect> = {
	american: Dialect.American,
	british: Dialect.British,
	australian: Dialect.Australian,
	canadian: Dialect.Canadian,
	indian: Dialect.Indian,
};

const OPINIONATED_RULES =
	/^(UseTitleCase|OxfordComma|LongSentences|DisjointPrefixes|Expand.*)$/;

const CATEGORY_BY_KIND: Record<string, IssueCategory | null> = {
	Spelling: "spelling",
	Typo: "spelling",
	Punctuation: "punctuation",
	Formatting: "punctuation",
	Capitalization: "punctuation",
	Style: "weasel",
	Enhancement: "weasel",
	Redundancy: "weasel",
	Readability: null,
};

const ACCEPTED_WORDS = new Set(["wellbeing"]);
const MAX_FIXES = 4;
const MIN_WORDS_FOR_LANGUAGE = 20;
const FOREIGN_SHARE = 0.4;
const LEAD_IN = `${"word ".repeat(100)}\n\n`;

export type Proofreader = {
	proofread: (
		markdown: string,
		options: CheckOptions,
	) => Promise<CorrectnessEngine>;
};

function linkTargets(markdown: string): [number, number][] {
	const targets: [number, number][] = [];
	visit(parseBody(markdown), "link", (node) => {
		const label = node.children.at(-1)?.position?.end.offset;
		const end = node.position?.end.offset;
		if (label !== undefined && end !== undefined) targets.push([label, end]);
	});
	return targets;
}

function isWhitespaceChar(text: string, index: number): boolean {
	const code = text.charCodeAt(index);
	if (code === 32 || (code >= 9 && code <= 13)) return true;
	if (code < 128) return false;
	return /\s/.test(text[index] ?? "");
}

export function isTechnicalToken(
	markdown: string,
	from: number,
	to: number,
): boolean {
	const word = markdown.slice(from, to);
	if (/\p{Ll}\p{Lu}/u.test(word) || /\p{N}/u.test(word)) return true;
	let start = from;
	while (start > 0 && !isWhitespaceChar(markdown, start - 1)) start -= 1;
	const head = start < from ? markdown.slice(start, from) : "";
	let end = to;
	while (end < markdown.length && !isWhitespaceChar(markdown, end)) end += 1;
	const tail = end > to ? markdown.slice(to, end) : "";
	return (
		/[\p{L}\p{N}][./@_\\]+$/u.test(head) ||
		/^[./@_\\]+[\p{L}\p{N}]/u.test(tail) ||
		(word.endsWith(".") && /^[\p{L}\p{N}]/u.test(tail)) ||
		/[@#/]$/.test(head)
	);
}

function fixesOf(lint: Lint, from: number, to: number): IssueFix[] {
	const seen = new Set<string>();
	const fixes: IssueFix[] = [];
	for (const suggestion of lint.suggestions()) {
		const kind = suggestion.kind();
		const fix =
			kind === SuggestionKind.InsertAfter
				? { from: to, to, text: suggestion.get_replacement_text() }
				: {
						from,
						to,
						text:
							kind === SuggestionKind.Remove
								? ""
								: suggestion.get_replacement_text(),
					};
		suggestion.free();
		const key = `${fix.from}:${fix.text}`;
		if (seen.has(key) || fixes.length >= MAX_FIXES) continue;
		seen.add(key);
		fixes.push(fix);
	}
	return fixes;
}

function messageOf(
	rule: string,
	text: string,
	message: string,
	fixes: readonly IssueFix[],
): string {
	if (rule === "SpellCheck") return `“${text}” is not in the dictionary.`;
	const article = rule === "AnA" ? fixes[0]?.text : undefined;
	if (article) return `Use “${article}” before the next word.`;
	return message.replace(/`([^`]*)`/g, "“$1”");
}

export async function createProofreader(
	binary: BinaryModule,
): Promise<Proofreader> {
	const linter = new LocalLinter({ binary });
	await linter.setup();
	const defaults = await linter.getDefaultLintConfig();
	let configured = "";

	const configure = async (options: CheckOptions) => {
		const key = JSON.stringify([options.variety, options.checksOff]);
		if (key === configured) return;
		await linter.setDialect(DIALECTS[options.variety]);
		const config: LintConfig = { ...defaults };
		for (const rule of Object.keys(config))
			if (OPINIONATED_RULES.test(rule)) config[rule] = false;
		for (const rule of options.checksOff)
			if (rule in config) config[rule] = false;
		await linter.setLintConfig(config);
		configured = key;
	};

	return {
		async proofread(markdown, options) {
			if (options.isOtherLanguage) {
				return { state: "not-english", issues: [] };
			}
			const { meta, frontmatter, body } = splitFrontmatter(markdown);
			const pieceLanguage = parseDocumentLanguage(meta.lang);
			if (pieceLanguage === "other") {
				return { state: "not-english", issues: [] };
			}
			const effectiveOptions =
				pieceLanguage && pieceLanguage !== options.variety
					? { ...options, variety: pieceLanguage }
					: options;
			await configure(effectiveOptions);
			const known = new Set(
				effectiveOptions.dictionary.map((word) => word.toLowerCase()),
			);
			const source = frontmatter.replace(/[^\n]/g, " ") + body;
			const targets = linkTargets(markdown);
			const groups = await linter.organizedLints(LEAD_IN + source, {
				language: "markdown",
			});
			const issues: FoundIssue[] = [];
			let unknownWords = 0;
			for (const [rule, lints] of Object.entries(groups)) {
				for (const lint of lints) {
					const span = lint.span();
					const from = span.start - LEAD_IN.length;
					const to = span.end - LEAD_IN.length;
					span.free();
					const kind = lint.lint_kind();
					const mapped = CATEGORY_BY_KIND[kind];
					const category = mapped === undefined ? "grammar" : mapped;
					const text = markdown.slice(from, to);
					const word = text.replace(/['’]s?$/, "").toLowerCase();
					const skip =
						category === null ||
						ACCEPTED_WORDS.has(word) ||
						from < 0 ||
						from >= to ||
						targets.some(([start, end]) => from < end && to > start) ||
						(category === "spelling" &&
							(known.has(word) ||
								known.has(text.toLowerCase()) ||
								isTechnicalToken(markdown, from, to)));
					if (rule === "SpellCheck" && !skip) unknownWords += 1;
					if (!skip) {
						const fixes = fixesOf(lint, from, to);
						issues.push({
							from,
							to,
							rule,
							category,
							message: messageOf(rule, text, lint.message(), fixes),
							fixes,
						});
					}
					lint.free();
				}
			}
			const words = source.match(/\p{L}+/gu)?.length ?? 0;
			if (
				words >= MIN_WORDS_FOR_LANGUAGE &&
				unknownWords / words > FOREIGN_SHARE
			)
				return { state: "not-english", issues: [] };
			return { state: "ready", issues };
		},
	};
}
