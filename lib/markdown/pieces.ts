import type { Nodes, Root } from "mdast";

import { parseMarkdown } from "./parse";
import { writeBeforeNext } from "./serialize";

export type Piece = { source: string; root: Readonly<Root> };

const RULE_FIRST = /^\uFEFF?---[ \t]*[\r\n]/;
const HEADER =
	/^\uFEFF?---[ \t]*[\r\n](?:[\s\S]*?[\r\n])??---[ \t]*(?![^\r\n])/;
const NEW_PARAGRAPH = /\n\n(?=\p{L})/gu;

let known: Map<string, Piece> | null = null;
const written = new WeakMap<Piece, string>();

export function sharingPieces<T>(work: () => T): T {
	const outer = known;
	known ??= new Map();
	try {
		return work();
	} finally {
		known = outer;
	}
}

function isOpen({ source, root }: Piece): boolean {
	let last: Nodes | undefined = root;
	while (last && "children" in last) last = last.children.at(-1);
	return (
		(last?.type === "code" || last?.type === "html") &&
		(last.position?.end.offset ?? Infinity) > source.length - 2
	);
}

function readPiece(source: string): Piece {
	const read = known?.get(source);
	if (read) return read;
	const piece = { source, root: parseMarkdown(source) };
	known?.set(source, piece);
	return piece;
}

export function readPieces(markdown: string): Piece[] {
	const header = HEADER.exec(markdown)?.[0].length ?? 0;
	if (markdown.includes("]:") || (!header && RULE_FIRST.test(markdown)))
		return [readPiece(markdown)];
	const ends = [...markdown.matchAll(NEW_PARAGRAPH)]
		.map(({ index }) => index + 2)
		.filter((index) => index > header);
	ends.push(markdown.length);
	const pieces: Piece[] = [];
	let from = 0;
	let next = 0;
	while (next < ends.length) {
		let piece = readPiece(markdown.slice(from, ends[next]));
		for (let step = 1; next < ends.length - 1 && isOpen(piece); step *= 2) {
			next = Math.min(next + step, ends.length - 1);
			piece = readPiece(markdown.slice(from, ends[next]));
		}
		pieces.push(piece);
		from = ends[next] ?? markdown.length;
		next += 1;
	}
	return pieces;
}

function write(piece: Piece): string {
	const text = written.get(piece) ?? writeBeforeNext(piece.root.children);
	written.set(piece, text);
	if (known && text !== piece.source && !known.has(text)) {
		const canonicalPiece = { source: text, root: piece.root };
		written.set(canonicalPiece, text);
		known.set(text, canonicalPiece);
	}
	return text;
}

export function normalizePieces(markdown: string): string {
	const text = readPieces(markdown).map(write).join("").slice(0, -2);
	return text === "" || /[\r\n]$/.test(text) ? text : `${text}\n`;
}
