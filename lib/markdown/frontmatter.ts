import { dump, load } from "js-yaml";
import type { Root } from "mdast";

import { headerOf } from "./header";
import { parseMarkdown, parseWithoutHeader } from "./parse";

/** The header/metadata fields Recto surfaces from YAML frontmatter. */
export type DocumentMeta = {
	title: string;
	subtitle: string;
	subject: string; // newsletter subject line (email "Subject:")
	preview: string; // newsletter preview / preheader text (inbox snippet)
	lang: string;
};

export type SplitDocument = {
	meta: DocumentMeta;
	/** Everything before the body, byte for byte: a byte order mark, the `---` block and the blank lines around it. */
	frontmatter: string;
	/** The rest of the document, byte for byte. */
	body: string;
};

export const EMPTY_META: DocumentMeta = {
	title: "",
	subtitle: "",
	subject: "",
	preview: "",
	lang: "",
};

function toStringField(
	value: unknown,
	activeArrays = new WeakSet<unknown[]>(),
): string {
	if (typeof value === "string") return value;
	if (value == null) return "";
	if (value instanceof Date) return value.toISOString();
	if (Array.isArray(value)) {
		if (activeArrays.has(value)) return "";
		activeArrays.add(value);
		try {
			return value.map((item) => toStringField(item, activeArrays)).join(",");
		} finally {
			activeArrays.delete(value);
		}
	}
	return typeof value === "object"
		? Object.prototype.toString.call(value)
		: String(value);
}

const META_KEYS = ["title", "subtitle", "subject", "preview", "lang"] as const;

const BLOCK = /^(\uFEFF?---[^\S\r\n]*(?:\r\n?|\n))([\s\S]*[\r\n])?(---\s*)$/;

type YamlMap = Record<string, unknown>;

function parseYaml(value: string): YamlMap | null {
	if (value.trim() === "") return {};
	try {
		const parsed = load(value);
		return Object.prototype.toString.call(parsed) === "[object Object]"
			? (parsed as YamlMap)
			: null;
	} catch {
		return null;
	}
}

const startsBlank = (yaml: string) => /^[^\S\r\n]*[\r\n]/.test(yaml);

/**
 * The values of a `---` block that is a header, or null when the block is text.
 * A header is a YAML mapping that holds one of Recto's fields or starts right
 * under its `---`. With a blank line first, "Note: buy milk" is a passage
 * between two rules.
 */
function parseHeader(yaml: string): YamlMap | null {
	const values = parseYaml(yaml);
	const isPassage =
		values !== null &&
		yaml.trim() !== "" &&
		startsBlank(yaml) &&
		!META_KEYS.some((key) => Object.hasOwn(values, key));
	return isPassage ? null : values;
}

function metaFrom(values: YamlMap): DocumentMeta {
	return {
		title: toStringField(values.title),
		subtitle: toStringField(values.subtitle),
		subject: toStringField(values.subject),
		preview: toStringField(values.preview),
		lang: toStringField(values.lang),
	};
}

/**
 * Split Markdown into its header fields, its frontmatter and its body.
 * `frontmatter + body` is always the input. A `---` block that isn't a header
 * (a passage between two rules, a header with a syntax error) is part of the
 * body, so an editor shows it instead of hiding the writer's text.
 */
export function splitFrontmatter(markdown: string): SplitDocument {
	const bom = markdown.startsWith("\uFEFF") ? 1 : 0;
	const header = headerOf(bom ? markdown.slice(bom) : markdown);
	const first = header ? parseMarkdown(header).children[0] : undefined;
	const values = first?.type === "yaml" ? parseHeader(first.value) : null;
	const end = values ? bom + (first?.position?.end.offset ?? 0) : 0;
	const blankLines = /^(?:[^\S\r\n]*(?:\r\n?|\n))*/.exec(markdown.slice(end));
	const bodyStart = Math.max(bom, end + (blankLines?.[0].length ?? 0));
	return {
		meta: metaFrom(values ?? {}),
		frontmatter: markdown.slice(0, bodyStart),
		body: markdown.slice(bodyStart),
	};
}

function headerText(markdown: string): string {
	const { frontmatter } = splitFrontmatter(markdown.replace(/^\uFEFF+/, ""));
	return /[^\s-]/.test(frontmatter) ? frontmatter.trimEnd() : "";
}

export function hasHeader(markdown: string): boolean {
	return headerText(markdown) !== "";
}

function leadingBoms(markdown: string): number {
	let count = 0;
	while (markdown.charCodeAt(count) === 0xfeff) count += 1;
	return count;
}

export function addsHeader(old: string, changed: string): boolean {
	const oldBoms = leadingBoms(old);
	const changedBoms = leadingBoms(changed);
	if (changedBoms > oldBoms) return true;
	const after = headerText(changed);
	if (!after) return false;
	const before = headerText(old);
	if (!before) return true;
	return (
		before !== after &&
		changed.length - changedBoms - after.length <
			old.length - oldBoms - before.length
	);
}

const bodies = new WeakMap<Root, Root>();

/** `root` without its frontmatter. `root` must be the parsed `markdown`. */
export function bodyOf(root: Root, markdown: string): Root {
	const [first, ...children] = root.children;
	if (first?.type !== "yaml") return root;
	const known = bodies.get(root);
	if (known) return known;
	const body = parseHeader(first.value)
		? { ...root, children }
		: parseWithoutHeader(markdown);
	bodies.set(root, body);
	return body;
}

/**
 * `root` without its frontmatter, also when that has a syntax error. A title or
 * an opening is looked for here. `root` must be the parsed `markdown`.
 */
export function proseOf(root: Root, markdown: string): Root {
	const [first, ...children] = root.children;
	return first?.type === "yaml" && !startsBlank(first.value)
		? { ...root, children }
		: bodyOf(root, markdown);
}

export function parseBody(markdown: string): Root {
	return bodyOf(parseMarkdown(markdown), markdown);
}

function setYamlKey(
	yaml: string,
	key: string,
	value: string,
	values: YamlMap,
	eol: string,
): string {
	const entry = value.trim()
		? dump({ [key]: value }, { lineWidth: -1 }).replaceAll("\n", eol)
		: "";
	const lines = yaml.match(/[^\r\n]*(?:\r\n?|\n)/g) ?? [];
	const isKey = new RegExp(`^(['"]?)${key}\\1\\s*:`);
	const start = lines.findIndex((line) => isKey.test(line));
	if (start < 0) return key === "title" ? entry + yaml : yaml + entry;
	const field = { [key]: values[key] };
	let end = start + 1;
	for (let last = end; last <= lines.length; last++) {
		if (sameYaml(parseYaml(lines.slice(start, last).join("")), field)) {
			end = last;
			break;
		}
		if (!/^[\s-]/.test(lines[last] ?? "")) break;
	}
	return [...lines.slice(0, start), entry, ...lines.slice(end)].join("");
}

function sameYaml(a: YamlMap | null, b: YamlMap): boolean {
	const text = (map: YamlMap) => dump(map, { sortKeys: true });
	return a !== null && text(a) === text(b);
}

/**
 * Put `meta` and `body` back together over the `frontmatter` that
 * `splitFrontmatter` returned. With no field changed the block is kept byte for
 * byte. Otherwise only the changed fields' lines are rewritten, so comments,
 * key order and unknown keys survive. No keys at all means no block. A body that
 * would then start as a header gets a blank line first, so it stays on show.
 */
export function composeFrontmatter(
	meta: DocumentMeta,
	body: string,
	frontmatter = "",
): string {
	const eol = /\r\n?|\n/.exec(frontmatter || body)?.[0] ?? "\n";
	const [, open = `---${eol}`, yaml = "", close = `---${eol}${eol}`] =
		BLOCK.exec(frontmatter) ?? [];
	const values = parseYaml(yaml) ?? {};
	const before = metaFrom(values);
	const changed = META_KEYS.filter((key) => meta[key] !== before[key]);

	const isClosed =
		/^([\r\n]\s*)?$/.test(body) || /(^\uFEFF?|[\r\n])$/.test(frontmatter);
	const beforeBody = isClosed ? "" : eol + eol;

	if (changed.length === 0) return `${frontmatter}${beforeBody}${body}`;

	const wanted = { ...values };
	let next = yaml;
	for (const key of changed) {
		next = setYamlKey(next, key, meta[key], values, eol);
		if (meta[key].trim()) wanted[key] = meta[key];
		else delete wanted[key];
	}
	if (!sameYaml(parseYaml(next), wanted)) {
		next = dump(wanted, { lineWidth: -1 }).replaceAll("\n", eol);
	}
	if (!next.trim() || next.trim() === "{}") {
		return splitFrontmatter(body).frontmatter.trim() ? eol + body : body;
	}
	if (!parseHeader(next)) next = next.replace(/^\s*[\r\n]/, "");
	return `${open}${next}${body ? close + beforeBody : `---${eol}`}${body}`;
}
