"use client";

import { type RefObject, useEffectEvent, useLayoutEffect, useRef } from "react";

const FIELD = "input, textarea";
const TAKES_TEXT = `[contenteditable='true'], ${FIELD}`;
const DIALOG = "[role='dialog'], [role='alertdialog']";
const TEXT_EVENTS = [
	"beforeinput",
	"compositionstart",
	"cut",
	"drop",
	"paste",
] as const;

export type PendingEnd = "escape" | "failed" | "replaced";

type PendingSurface = { yieldToNext: () => void };

type PendingSurfaceOptions = {
	load: () => Promise<unknown>;
	onEnd: (reason: PendingEnd) => void;
	menuTrigger?: RefObject<HTMLElement | null>;
};

let surfaces: PendingSurface[] = [];

function asElement(target: EventTarget | null): Element | null {
	return target instanceof Element ? target : null;
}

function dialogAround(element: Element | null): Element | null {
	return element?.closest(DIALOG) ?? null;
}

function takesPageText(element: Element | null): element is HTMLElement {
	return (
		element instanceof HTMLElement &&
		element.closest(TAKES_TEXT) !== null &&
		dialogAround(element) === null
	);
}

export function usePendingSurface({
	load,
	onEnd,
	menuTrigger,
}: PendingSurfaceOptions): RefObject<HTMLDivElement | null> {
	const ref = useRef<HTMLDivElement>(null);
	const end = useEffectEvent(onEnd);

	useLayoutEffect(() => {
		const element = ref.current;
		const listeners = new AbortController();
		const options = { capture: true, signal: listeners.signal };
		const surface = { yieldToNext: () => end("replaced") };
		let returnTo: HTMLElement | null = null;
		let isWaiting = true;

		const previous = surfaces.at(-1);
		surfaces.push(surface);
		previous?.yieldToNext();
		const openedIn = dialogAround(document.activeElement);

		const isOnTop = () => surfaces.at(-1) === surface;
		const isInOtherDialog = (target: Element | null) => {
			const dialog = dialogAround(target);
			return dialog !== null && dialog !== openedIn;
		};
		const takeFocusFrom = (target: HTMLElement) => {
			returnTo = target;
			element?.focus({ preventScroll: true });
			document.getSelection()?.removeAllRanges();
		};
		const release = () => {
			listeners.abort();
			surfaces = surfaces.filter((other) => other !== surface);
			if (document.activeElement === element) {
				returnTo?.focus({ preventScroll: true });
			}
		};
		const stop = (event: Event) => {
			event.preventDefault();
			event.stopImmediatePropagation();
		};

		const onKeyDown = (event: KeyboardEvent) => {
			if (!isOnTop() || event.isComposing) return;
			const target = asElement(event.target);
			if (event.key === "Escape") {
				if (isInOtherDialog(target)) return;
				stop(event);
				release();
				end("escape");
				return;
			}
			if (event.ctrlKey || event.metaKey) return;
			if (takesPageText(target)) stop(event);
		};
		const onText = (event: Event) => {
			if (isOnTop() && !dialogAround(asElement(event.target))) stop(event);
		};
		const onFocusIn = (event: FocusEvent) => {
			if (!isOnTop()) return;
			const target = asElement(event.target);
			const isTaken =
				isInOtherDialog(target) || (menuTrigger && target?.matches(FIELD));
			if (isTaken) end("replaced");
			else if (takesPageText(target)) takeFocusFrom(target);
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = asElement(event.target);
			if (menuTrigger && !menuTrigger.current?.contains(target)) {
				end("replaced");
			}
		};

		if (takesPageText(document.activeElement)) {
			takeFocusFrom(document.activeElement);
		}
		window.addEventListener("keydown", onKeyDown, options);
		window.addEventListener("focusin", onFocusIn, options);
		window.addEventListener("pointerdown", onPointerDown, options);
		for (const type of TEXT_EVENTS) {
			window.addEventListener(type, onText, options);
		}
		load().catch(() => {
			if (!isWaiting) return;
			release();
			end("failed");
		});
		return () => {
			isWaiting = false;
			release();
		};
	}, [load, menuTrigger]);

	return ref;
}
