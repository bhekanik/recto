const KEY = "recto:device-origin";
const SUGGESTION_ORIGIN = /^(review:.*|ai:review:\S+)$/;
const RESERVED_ORIGIN = /^(ai:)?(?=review:)|^(?=server$)/;
let cached: string | null = null;

export function isSuggestionOrigin(origin: string | undefined): boolean {
	return origin !== undefined && SUGGESTION_ORIGIN.test(origin);
}

export function isKeptDraft(node: {
	origin?: string;
	parentNodeId: string | null;
}): boolean {
	return node.origin === "server" && node.parentNodeId !== null;
}

export function ownerOrigin(origin: string): string {
	return origin.replace(RESERVED_ORIGIN, "$& ");
}

/**
 * A stable per-device id used as docNodes.origin (provenance + origin-guard,
 * blueprint 07 §3.1). Persisted in localStorage so it survives reloads.
 */
export function getDeviceOrigin(): string {
	if (cached) return cached;
	if (typeof window === "undefined") return "server";
	try {
		const existing = window.localStorage.getItem(KEY);
		if (existing) {
			cached = existing;
			return existing;
		}
		const fresh = crypto.randomUUID();
		window.localStorage.setItem(KEY, fresh);
		cached = fresh;
		return fresh;
	} catch {
		cached = crypto.randomUUID();
		return cached;
	}
}
