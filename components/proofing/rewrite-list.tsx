"use client";

import { diffWordsWithSpace } from "diff";
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef } from "react";

import type { AssistAvailability } from "@/components/ai/assist-panel";
import { Button } from "@/components/ui/button";
import { visibleText } from "@/lib/markdown/visible-text";
import type { Issue } from "@/lib/proofing/types";
import type { Rewrites } from "@/lib/writing/rewrites";

export type RewriteSource = {
	availability: AssistAvailability;
	turnOn: () => void;
	ask: (
		issue: Issue,
		options: { isQuiet: boolean },
	) => Promise<Rewrites | null>;
	recall: (issue: Issue) => Rewrites | null;
	isCurrent: (rewrites: Rewrites) => boolean;
	apply: (rewrites: Rewrites, text: string) => boolean;
};

const note =
	"text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]";

function shown(text: string) {
	return visibleText(text, 0, text.length);
}

function Changed({ before, after }: { before: string; after: string }) {
	let at = 0;
	return diffWordsWithSpace(shown(before), shown(after))
		.filter((part) => !part.removed)
		.map((part) => {
			const key = at;
			at += part.value.length;
			return part.added && part.value.trim() ? (
				<span key={key} className="font-medium text-[var(--color-ink-primary)]">
					{part.value}
				</span>
			) : (
				part.value
			);
		});
}

type SuggestionsProps = {
	source: RewriteSource;
	rewrites: Rewrites | null;
	onUse: (text: string) => void;
};

function Suggestions({ source, rewrites, onUse }: SuggestionsProps) {
	if (source.availability === "shared")
		return (
			<p className={note}>
				Assist writes the suggestions, and it is off while this document is
				shared.
			</p>
		);
	if (source.availability === "off")
		return (
			<div className="flex flex-col items-start gap-2">
				<p className={note}>
					Assist writes the suggestions, and it is off. When it is on, a click
					on a marked word sends this draft to the AI service.
				</p>
				<Button size="sm" variant="outline" onClick={source.turnOn}>
					Turn on Assist
				</Button>
			</div>
		);
	if (!rewrites)
		return (
			<p role="status" className={`flex min-h-36 items-start gap-2 ${note}`}>
				<LoaderCircle
					aria-hidden
					className="mt-1 size-3 animate-spin motion-reduce:animate-none"
				/>
				Writing suggestions…
			</p>
		);
	if (rewrites.texts.length === 0)
		return (
			<p role="status" className={note}>
				Assist found no better wording for this sentence.
			</p>
		);
	return (
		<ul aria-label="Suggested rewrites" className="flex flex-col gap-1">
			{rewrites.texts.map((text) => (
				<li key={text}>
					<Button
						size="sm"
						variant="outline"
						className="h-auto w-full justify-start whitespace-normal py-1.5 text-left font-normal text-[var(--color-ink-secondary)]"
						onClick={() => onUse(text)}
					>
						<span>
							<Changed before={rewrites.passage} after={text} />
						</span>
					</Button>
				</li>
			))}
		</ul>
	);
}

export function RewriteList({
	takesFocus,
	...props
}: SuggestionsProps & { takesFocus: boolean }) {
	const { rewrites, source } = props;
	const ref = useRef<HTMLDivElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: new content is what moves the focus
	useEffect(() => {
		if (!takesFocus) return;
		const root = ref.current;
		(root?.querySelector("button") ?? root)?.focus({ preventScroll: true });
	}, [rewrites, source.availability, takesFocus]);
	return (
		<div
			ref={ref}
			tabIndex={-1}
			aria-live={takesFocus ? undefined : "polite"}
			className="outline-none"
		>
			<Suggestions {...props} />
		</div>
	);
}
