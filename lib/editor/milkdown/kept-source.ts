import {
	documentSerializerCtx,
	remarkCtx,
	schemaCtx,
	serializerCtx,
} from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import { type MarkdownSource, SerializerState } from "@milkdown/transformer";

type Definition = { text: string; blocksBefore: number };

function unusedDefinitions({
	source,
	blocks,
	detached,
}: MarkdownSource): Definition[] {
	const used = new Set(blocks?.flatMap((block) => block?.requires ?? []));
	return detached
		.filter(({ id }) => !used.has(id))
		.map(({ from, to }) => ({
			text: source.slice(from, to),
			blocksBefore:
				blocks?.filter((block) => block && block.to <= from).length ?? 0,
		}));
}

export function keepSourceOfEditedDocuments(ctx: Ctx): void {
	const split = SerializerState.createSegmenter(
		ctx.get(schemaCtx),
		ctx.get(remarkCtx),
	);
	ctx.update(documentSerializerCtx, (serialize) => (doc, sources) => {
		const markdown = serialize(doc, sources);
		const kept = sources?.current;
		if (!kept || !markdown.trim()) return markdown;
		const eol = kept.source.includes("\r\n") ? "\r\n" : "\n";
		const definitions = unusedDefinitions(kept);
		if (eol === "\n" && definitions.length === 0) return markdown;
		if (markdown !== ctx.get(serializerCtx)(doc)) return markdown;

		const { segments } = split(doc);
		if (!segments) return markdown;
		const { texts, separators } = segments;
		const last = texts.length;
		const pieces = Array.from({ length: last + 1 }, (_, index) => {
			const here = definitions
				.filter(({ blocksBefore }) => Math.min(blocksBefore, last) === index)
				.map(({ text }) => text);
			return here.join(`${eol}${eol}`);
		});
		const body = texts.reduce((written, text, index) => {
			const between = pieces[index];
			const separator = index === 0 ? "" : (separators[index - 1] ?? "\n\n");
			if (!between) return written + separator + text;
			return `${written}${index === 0 ? "" : "\n\n"}${between}\n\n${text}`;
		}, "");
		const tail = pieces[last] ? `\n\n${pieces[last]}\n` : "\n";
		return (body + tail).replace(/\r?\n/g, eol);
	});
}
