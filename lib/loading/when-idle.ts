export function whenIdle(fn: () => void): () => void {
	if ("requestIdleCallback" in window) {
		const handle = window.requestIdleCallback(fn, { timeout: 500 });
		return () => window.cancelIdleCallback(handle);
	}
	const handle = setTimeout(fn, 0);
	return () => clearTimeout(handle);
}
