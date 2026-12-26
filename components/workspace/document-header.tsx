"use client";

import { useEffect, useRef, useState } from "react";

import { EMAIL_FIELDS_EVENT } from "@/lib/events";
import type { DocumentMeta } from "@/lib/markdown";

type AutoFieldProps = {
	value: string;
	onChange: (value: string) => void;
	onEnter?: () => void;
	placeholder: string;
	ariaLabel: string;
	className: string;
	emailSubject?: boolean;
	readOnly?: boolean;
};

/** Single-logical-line field that grows with wrapped content (no scrollbar). */
function AutoField({
	value,
	onChange,
	onEnter,
	placeholder,
	ariaLabel,
	className,
	emailSubject,
	readOnly,
}: AutoFieldProps) {
	const ref = useRef<HTMLTextAreaElement>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `value` is the resize trigger — re-measure whenever the content changes (typed or set externally)
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${el.scrollHeight}px`;
	}, [value]);

	return (
		<textarea
			ref={ref}
			rows={1}
			data-email-subject={emailSubject || undefined}
			value={value}
			readOnly={readOnly}
			placeholder={placeholder}
			aria-label={ariaLabel}
			onChange={(event) => onChange(event.target.value)}
			onKeyDown={(event) => {
				// Enter commits to the body rather than inserting a newline in the title.
				if (event.key === "Enter") {
					event.preventDefault();
					onEnter?.();
				}
			}}
			className={className}
		/>
	);
}

type DocumentHeaderProps = {
	meta: DocumentMeta;
	onChange: (meta: DocumentMeta) => void;
	/** Enter in title/subtitle moves the writer into the body. */
	onEnterBody?: () => void;
	readOnly?: boolean;
};

/**
 * Substack-style document header: title (h1) + subtitle + divider, sitting at the
 * top of the rich writing surface. Backed by YAML frontmatter via the pane.
 */
export function DocumentHeader({
	meta,
	onChange,
	onEnterBody,
	readOnly,
}: DocumentHeaderProps) {
	const rootRef = useRef<HTMLDivElement>(null);
	const [emailAsked, setEmailAsked] = useState(false);
	const showEmail =
		emailAsked || meta.subject.trim() !== "" || meta.preview.trim() !== "";

	useEffect(() => {
		const onAsk = () => {
			const root = rootRef.current;
			if (!root?.closest("[data-pane-id][data-active]")) return;
			setEmailAsked(true);
			requestAnimationFrame(() =>
				root.querySelector<HTMLElement>("[data-email-subject]")?.focus(),
			);
		};
		window.addEventListener(EMAIL_FIELDS_EVENT, onAsk);
		return () => window.removeEventListener(EMAIL_FIELDS_EVENT, onAsk);
	}, []);

	return (
		<div ref={rootRef} className="recto-doc-header" data-doc-header>
			<AutoField
				value={meta.title}
				onChange={(title) => onChange({ ...meta, title })}
				onEnter={onEnterBody}
				readOnly={readOnly}
				placeholder="Title"
				ariaLabel="Document title"
				className="recto-doc-title"
			/>
			<AutoField
				value={meta.subtitle}
				onChange={(subtitle) => onChange({ ...meta, subtitle })}
				onEnter={onEnterBody}
				readOnly={readOnly}
				placeholder="Add a subtitle…"
				ariaLabel="Document subtitle"
				className="recto-doc-subtitle"
			/>
			{showEmail && (
				<>
					<AutoField
						value={meta.subject}
						onChange={(subject) => onChange({ ...meta, subject })}
						onEnter={onEnterBody}
						readOnly={readOnly}
						placeholder="Email subject"
						ariaLabel="Email subject line"
						emailSubject
						className="recto-doc-meta-field"
					/>
					<AutoField
						value={meta.preview}
						onChange={(preview) => onChange({ ...meta, preview })}
						onEnter={onEnterBody}
						readOnly={readOnly}
						placeholder="Text shown after the subject in an inbox"
						ariaLabel="Email preview text"
						className="recto-doc-meta-field"
					/>
				</>
			)}
			<hr className="recto-doc-divider" />
		</div>
	);
}
