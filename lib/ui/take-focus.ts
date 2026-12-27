export const DIALOG = "[role='dialog'], [role='alertdialog']";
const POPOVER = "[data-slot='popover-content']";

function isDialogInUse(): boolean {
	return [...document.querySelectorAll(DIALOG)].some(
		(dialog) =>
			!dialog.hasAttribute("data-closed") &&
			(!dialog.matches(POPOVER) || dialog.contains(document.activeElement)),
	);
}

export function takeFocusWhenFree(element: HTMLElement): () => void {
	if (!isDialogInUse()) {
		element.focus();
		return () => {};
	}
	let isStopped = false;
	const afterDialog = new MutationObserver(() => {
		if (document.querySelector(DIALOG)) return;
		afterDialog.disconnect();
		if (document.activeElement === document.body) element.focus();
	});
	const settle = () => {
		if (isStopped) return;
		if (isDialogInUse()) {
			afterDialog.observe(document.body, { childList: true, subtree: true });
		} else {
			element.focus();
		}
	};
	queueMicrotask(() => queueMicrotask(settle));
	return () => {
		isStopped = true;
		afterDialog.disconnect();
	};
}
