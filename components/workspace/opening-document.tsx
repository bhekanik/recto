import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { Id } from "@/convex/_generated/dataModel";
import type { OpeningDraft } from "@/lib/studio/use-document-actions";
import type { DocumentModelRegistry } from "@/lib/workspace/document-registry";

export function OpeningDocument({
	draft,
	finish,
	activeId,
	paneId,
	registry,
}: {
	draft: OpeningDraft;
	finish: () => void;
	activeId: Id<"documents"> | null;
	paneId: string | undefined;
	registry: DocumentModelRegistry;
}) {
	const input = useRef<HTMLTextAreaElement>(null);
	const composing = useRef(false);
	const completed = useRef(false);
	const [recover, setRecover] = useState(false);
	useLayoutEffect(() => {
		const field = input.current;
		if (!field) return;
		field.focus();
		const warn = (event: BeforeUnloadEvent) => {
			if (field.value) event.preventDefault();
		};
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, []);
	useLayoutEffect(() => {
		const field = input.current;
		if (!field || recover || completed.current) return;
		const { target } = draft;
		function stop() {
			if (field?.value) setRecover(true);
			else finish();
		}
		const timeout = window.setTimeout(stop, 15000);
		const timer = window.setInterval(() => {
			if (composing.current || completed.current) return;
			if (target === "failed" || paneId !== draft.paneId) {
				stop();
				return;
			}
			if (target === "waiting" || activeId !== target) return;
			const pane = registry.getRegistration(target, draft.paneId);
			if (!pane) return;
			const text = field.value;
			const focused = document.activeElement === field;
			if (pane.mode === "rich") {
				const view = pane.richRef.current?.getPmView();
				if (!view) return;
				if (text && (!view.editable || !view.pasteText(text))) {
					stop();
					return;
				}
				if (focused) view.focus();
			} else if (pane.mode === "raw") {
				const view = pane.cmRef.current?.getCmView();
				if (!view) return;
				if (view.state.readOnly) {
					stop();
					return;
				}
				if (text) view.dispatch(view.state.replaceSelection(text));
				if (focused) view.focus();
			} else {
				stop();
				return;
			}
			completed.current = true;
			finish();
		}, 16);
		return () => {
			window.clearInterval(timer);
			window.clearTimeout(timeout);
		};
	}, [draft, activeId, paneId, registry, finish, recover]);
	return (
		<div className="absolute inset-0 z-10 flex flex-col bg-[var(--color-bg-app)] p-4">
			{recover && (
				<div role="alert">
					Copy your text before closing. Recto could not add it to the new
					document. <Button onClick={finish}>Close</Button>
				</div>
			)}
			<Textarea
				ref={input}
				aria-label="New document"
				placeholder="Opening document…"
				className="min-h-0 flex-1 resize-none"
				onCompositionStart={() => {
					composing.current = true;
				}}
				onCompositionEnd={() => {
					composing.current = false;
				}}
			/>
		</div>
	);
}
