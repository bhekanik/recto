"use client";

import { type ReactNode, useMemo } from "react";

import { DocumentHeader } from "@/components/workspace/document-header";
import { type DocumentMeta, splitFrontmatter } from "@/lib/markdown";
import { cn } from "@/lib/utils";

const MAX_PREVIEW_BLOCKS = 24;
const MAX_PREVIEW_CHARS = 8_000;
const INLINE_TOKEN =
	/(\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`|\[([^\]\n]+)\]\([^)\n]+\))/g;

const NOOP_META = (_meta: DocumentMeta) => {};

function renderInline(text: string): ReactNode[] {
	const out: ReactNode[] = [];
	let last = 0;
	let key = 0;
	for (const match of text.matchAll(INLINE_TOKEN)) {
		const index = match.index ?? 0;
		if (index > last) out.push(text.slice(last, index));
		const token = match[0];
		const linkLabel = match[2];
		if (linkLabel !== undefined) {
			out.push(<span key={key++}>{linkLabel}</span>);
		} else if (
			(token.startsWith("**") && token.endsWith("**")) ||
			(token.startsWith("__") && token.endsWith("__"))
		) {
			out.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
		} else if (
			(token.startsWith("*") && token.endsWith("*")) ||
			(token.startsWith("_") && token.endsWith("_"))
		) {
			out.push(<em key={key++}>{token.slice(1, -1)}</em>);
		} else if (token.startsWith("`") && token.endsWith("`")) {
			out.push(<code key={key++}>{token.slice(1, -1)}</code>);
		} else {
			out.push(token);
		}
		last = index + token.length;
	}
	if (last < text.length) out.push(text.slice(last));
	return out;
}

function splitMarkdownBlocks(slice: string): string[] {
	const lines = slice.trimStart().split(/\r?\n/);
	const blocks: string[] = [];
	let current: string[] = [];
	let fenceChar: string | null = null;
	let fenceLength = 0;

	const flush = () => {
		if (current.length === 0) return;
		blocks.push(current.join("\n"));
		current = [];
	};

	for (const line of lines) {
		if (blocks.length >= MAX_PREVIEW_BLOCKS) break;
		if (fenceChar !== null) {
			current.push(line);
			const closeMatch = /^(```+|~~~+)\s*$/.exec(line.trim());
			if (
				closeMatch?.[1] &&
				closeMatch[1][0] === fenceChar &&
				closeMatch[1].length >= fenceLength
			) {
				fenceChar = null;
				fenceLength = 0;
				flush();
			}
			continue;
		}
		if (line.trim() === "") {
			flush();
			continue;
		}
		const openMatch = /^(```+|~~~+)/.exec(line.trimStart());
		if (openMatch?.[1]) {
			flush();
			fenceChar = openMatch[1][0] ?? null;
			fenceLength = openMatch[1].length;
			current.push(line);
			continue;
		}
		current.push(line);
	}
	if (blocks.length < MAX_PREVIEW_BLOCKS) flush();
	return blocks;
}

function renderBlocks(body: string): ReactNode[] {
	const slice =
		body.length > MAX_PREVIEW_CHARS ? body.slice(0, MAX_PREVIEW_CHARS) : body;
	const chunks = splitMarkdownBlocks(slice);
	const nodes: ReactNode[] = [];
	for (let i = 0; i < chunks.length && nodes.length < MAX_PREVIEW_BLOCKS; i++) {
		const raw = chunks[i]?.trim();
		if (!raw) continue;
		const heading = /^(#{1,6})\s+([\s\S]+)$/.exec(raw);
		if (heading) {
			const level = heading[1]?.length ?? 1;
			const content = renderInline(heading[2] ?? "");
			if (level === 1) nodes.push(<h1 key={i}>{content}</h1>);
			else if (level === 2) nodes.push(<h2 key={i}>{content}</h2>);
			else if (level === 3) nodes.push(<h3 key={i}>{content}</h3>);
			else if (level === 4) nodes.push(<h4 key={i}>{content}</h4>);
			else if (level === 5) nodes.push(<h5 key={i}>{content}</h5>);
			else nodes.push(<h6 key={i}>{content}</h6>);
			continue;
		}
		const fenceOpen = /^(```+|~~~+)/.exec(raw);
		if (fenceOpen?.[1]) {
			const lines = raw.split(/\r?\n/);
			const lastLine = lines.at(-1)?.trim() ?? "";
			const fenceClose = /^(```+|~~~+)$/.exec(lastLine);
			const hasClose =
				lines.length > 1 &&
				fenceClose?.[1] !== undefined &&
				fenceClose[1][0] === fenceOpen[1][0] &&
				fenceClose[1].length >= fenceOpen[1].length;
			const inner = lines.slice(1, hasClose ? -1 : undefined).join("\n");
			nodes.push(
				<pre key={i}>
					<code>{inner}</code>
				</pre>,
			);
			continue;
		}
		if (raw.startsWith("> ")) {
			const text = raw
				.split(/\r?\n/)
				.map((line) => line.replace(/^>\s?/, ""))
				.join("\n");
			nodes.push(
				<blockquote key={i}>
					<p>{renderInline(text)}</p>
				</blockquote>,
			);
			continue;
		}
		const lines = raw.split(/\r?\n/);
		if (lines.every((line) => /^[-*+]\s+/.test(line))) {
			const items: ReactNode[] = [];
			for (let j = 0; j < lines.length; j++) {
				const line = lines[j] ?? "";
				items.push(
					<li key={`li-${i}-${j}`}>
						{renderInline(line.replace(/^[-*+]\s+/, ""))}
					</li>,
				);
			}
			nodes.push(<ul key={i}>{items}</ul>);
			continue;
		}
		nodes.push(<p key={i}>{renderInline(raw)}</p>);
	}
	return nodes;
}

export function InitialRichProse({
	markdown,
	lang,
	className,
	decorative = false,
}: {
	markdown: string;
	lang?: string;
	className?: string;
	decorative?: boolean;
}) {
	const { meta, blocks } = useMemo(() => {
		const { meta: parsedMeta, body } = splitFrontmatter(markdown);
		return { meta: parsedMeta, blocks: renderBlocks(body) };
	}, [markdown]);

	return (
		<div
			lang={lang}
			aria-hidden={decorative || undefined}
			className={cn(
				"recto-editor-body recto-rich-pane recto-preview h-full min-h-0 overflow-auto bg-[var(--color-bg-surface)]",
				className,
			)}
		>
			<DocumentHeader meta={meta} onChange={NOOP_META} readOnly />
			<div className="recto-prose">{blocks}</div>
		</div>
	);
}
