import type { Nodes } from "mdast";
import { visit } from "unist-util-visit";

import { readTree } from "./parse";
import { textOf } from "./visible-text";

const FREE = new Set(["root", "text", "emphasis", "strong", "delete", "break"]);
const LINKS = new Set(["link", "linkReference"]);
const IMAGES = new Set(["image", "imageReference"]);
const DETAILS = [
	"url",
	"title",
	"alt",
	"identifier",
	"depth",
	"ordered",
	"checked",
] as const;
const LITERAL_MARKS = /\S*[*_~`[\]]\S*/g;

function isEmptyLink(node: Nodes): boolean {
	return (
		LINKS.has(node.type) &&
		"children" in node &&
		!textOf(node).trim() &&
		!node.children.some(({ type }) => IMAGES.has(type))
	);
}

function markupOf(node: Nodes): string {
	const details = Object.entries(node).filter(([key]) =>
		DETAILS.some((detail) => detail === key),
	);
	return JSON.stringify([
		node.type,
		details,
		"value" in node ? node.value : "",
		isEmptyLink(node),
	]);
}

function read(markdown: string) {
	const markup: string[] = [];
	const literals = new Map<string, number>();
	visit(readTree(markdown), (node) => {
		if (!FREE.has(node.type)) markup.push(markupOf(node));
		if (node.type !== "text") return;
		for (const [token] of node.value.matchAll(LITERAL_MARKS))
			literals.set(token, (literals.get(token) ?? 0) + 1);
	});
	return { markup: markup.sort().join("\n"), literals };
}

export function keepsMarkup(before: string, after: string): boolean {
	const old = read(before);
	const now = read(after);
	return (
		old.markup === now.markup &&
		[...now.literals].every(
			([token, count]) => count <= (old.literals.get(token) ?? 0),
		)
	);
}
