"use client";

import { useEffect, useEffectEvent } from "react";

const TAKES_TEXT = "[contenteditable='true'], input, textarea";

export function useHeldKeys(
	load: () => Promise<unknown>,
	onEnd: (reason: "escape" | "failed") => void,
): void {
	const end = useEffectEvent(onEnd);
	useEffect(() => {
		let isWaiting = true;
		const hold = (event: KeyboardEvent) => {
			if (event.ctrlKey || event.metaKey) return;
			const isTyping =
				event.target instanceof Element &&
				event.target.closest(TAKES_TEXT) !== null;
			if (event.key !== "Escape" && !isTyping) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			if (event.key === "Escape") end("escape");
		};
		const release = () => window.removeEventListener("keydown", hold, true);
		window.addEventListener("keydown", hold, true);
		load().catch(() => {
			release();
			if (isWaiting) end("failed");
		});
		return () => {
			isWaiting = false;
			release();
		};
	}, [load]);
}
