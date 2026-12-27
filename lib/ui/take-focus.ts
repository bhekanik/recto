export const DIALOG = "[role='dialog'], [role='alertdialog']";
const POPOVER = "[data-slot='popover-content']";

function isOpen(dialog: Element): boolean {
	return dialog.isConnected && !dialog.hasAttribute("data-closed");
}

function dialogsInUse(): Element[] {
	return [...document.querySelectorAll(DIALOG)].filter(
		(dialog) =>
			isOpen(dialog) &&
			(!dialog.matches(POPOVER) || dialog.contains(document.activeElement)),
	);
}

function hasFocusNowhere(): boolean {
	const focused = document.activeElement;
	return (
		!focused || focused === document.body || focused.closest(DIALOG) !== null
	);
}

export function takeFocusWhenFree(element: HTMLElement): () => void {
	if (dialogsInUse().length === 0) {
		element.focus();
		return () => {};
	}
	let blocking: Element[] = [];
	let hasWaited = false;
	const waiting = new AbortController();
	const { signal } = waiting;
	const observer = new MutationObserver(() => {
		if (!blocking.some(isOpen)) checkWhenFocusSettles();
	});
	const stop = () => {
		waiting.abort();
		observer.disconnect();
	};
	const stopIfFocusLeaves = ({ target }: FocusEvent) => {
		const isInDialog = blocking.some(
			(dialog) => target instanceof Node && dialog.contains(target),
		);
		if (!isInDialog) stop();
	};
	const wait = () => {
		hasWaited = true;
		observer.observe(document.body, {
			attributeFilter: ["data-closed"],
			childList: true,
			subtree: true,
		});
		window.addEventListener("focusin", stopIfFocusLeaves, {
			capture: true,
			signal,
		});
	};
	const check = () => {
		if (signal.aborted) return;
		blocking = dialogsInUse();
		if (blocking.length > 0) {
			if (!hasWaited) wait();
			return;
		}
		stop();
		if (!hasWaited || hasFocusNowhere()) element.focus();
	};
	const checkWhenFocusSettles = () => {
		queueMicrotask(() => queueMicrotask(check));
	};
	checkWhenFocusSettles();
	return stop;
}
