import { act, createElement, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
	MilkdownEditor,
	type MilkdownEditorHandle,
} from "@/lib/editor/milkdown";
import type { CommentMark } from "@/lib/review/comment-decorations-pm";
import {
	dispatchSetComments,
	SET_COMMENTS_EVENT,
	type SetCommentsDetail,
} from "@/lib/review/summon";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

it("keeps comment highlights pushed before async Milkdown mount completes", async () => {
	const markdown = "Alpha beta gamma.\n";
	const pm: CommentMark[] = [
		{
			commentId: "c1",
			quote: "beta",
			occurrence: 0,
			matchCount: 1,
			resolved: false,
		},
	];
	let captured: MilkdownEditorHandle | null = null;

	function Pane() {
		const richRef = useRef<MilkdownEditorHandle>(null);
		useEffect(() => {
			captured = richRef.current;
			const onSet = (event: Event) => {
				const detail = (event as CustomEvent<SetCommentsDetail>).detail;
				richRef.current?.setCommentHighlights(detail.pm);
			};
			window.addEventListener(SET_COMMENTS_EVENT, onSet);
			return () => window.removeEventListener(SET_COMMENTS_EVENT, onSet);
		}, []);
		useEffect(() => {
			richRef.current?.seed(markdown, { programmatic: true });
		}, []);
		return createElement(MilkdownEditor, { ref: richRef });
	}

	function Host() {
		useEffect(() => {
			dispatchSetComments({ cm: [], pm });
		}, []);
		return createElement(Pane);
	}

	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);
	await act(async () => {
		root.render(createElement(Host));
	});

	const view = await vi.waitFor(
		() => {
			const mounted = captured?.getPmView();
			if (!mounted?.state.doc.textContent.includes("Alpha")) {
				throw new Error("not ready");
			}
			return mounted;
		},
		{ timeout: 10_000 },
	);

	expect(view.dom.querySelectorAll('[data-comment-id="c1"]')).toHaveLength(1);
	await act(async () => root.unmount());
});
