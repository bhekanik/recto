/** The element that scrolls `el`: itself, or the nearest one around it. */
export function scrollerOf(el: HTMLElement | null): HTMLElement | null {
	let node = el;
	while (node) {
		const { overflowY } = window.getComputedStyle(node);
		if (
			(overflowY === "auto" ||
				overflowY === "scroll" ||
				overflowY === "overlay") &&
			node.scrollHeight > node.clientHeight
		) {
			return node;
		}
		node = node.parentElement;
	}
	return null;
}
