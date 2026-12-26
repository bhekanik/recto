/**
 * Shared document handoff between the web app and the macOS app.
 *
 * Web → Mac: `recto://document/<convexId>`
 * Mac → Web: `/?doc=<convexId>`
 */

export const DOC_QUERY_PARAM = "doc";
const DOCUMENT_LIST_PARAM = "documents";

/** Opens the studio at the document list, without the documents open before. */
export const DOCUMENT_LIST_PATH = `/?${DOCUMENT_LIST_PARAM}`;
export const MAC_APP_SCHEME = "recto";

type NavigatorPlatform = {
	platform?: string;
	maxTouchPoints?: number;
	userAgentData?: { platform?: string };
};

export function isMacOSPlatform(
	nav: NavigatorPlatform | undefined = typeof navigator === "undefined"
		? undefined
		: navigator,
): boolean {
	if (!nav) return false;
	// Desktop-mode Safari on iPadOS reports platform "MacIntel" too; the Mac
	// app can't be there, and a touch screen is what tells the two apart.
	if ((nav.maxTouchPoints ?? 0) > 0) return false;
	if (nav.userAgentData?.platform === "macOS") return true;
	return typeof nav.platform === "string" && /Mac/.test(nav.platform);
}

export function parseDocSearchParam(search: string): string | null {
	const raw = search.startsWith("?") ? search.slice(1) : search;
	const value = new URLSearchParams(raw).get(DOC_QUERY_PARAM)?.trim() ?? "";
	return value.length > 0 ? value : null;
}

export function isDocumentListLink(): boolean {
	const search = globalThis.window?.location.search;
	return new URLSearchParams(search).has(DOCUMENT_LIST_PARAM);
}

/** Path + search + hash with our parameters removed, for `history.replaceState`. */
export function stripDocSearchParam(href: string): string {
	const url = new URL(href);
	url.searchParams.delete(DOC_QUERY_PARAM);
	url.searchParams.delete(DOCUMENT_LIST_PARAM);
	return `${url.pathname}${url.search}${url.hash}`;
}

/** Characters of Markdown before the caret the Mac app matches on. */
const CARET_CONTEXT_LENGTH = 32;

/**
 * `recto://document/<id>`, and with a caret, `?at=<offset>&ctx=<text>`: the
 * caret's UTF-16 offset in the canonical Markdown, plus the text just before
 * it, so the Mac app can find the place even if its copy of the text is a
 * sync behind.
 */
export function macAppDocumentURL(
	documentId: string,
	caret?: { markdown: string; at: number },
): string {
	const base = `${MAC_APP_SCHEME}://document/${documentId}`;
	if (!caret) return base;
	const at = Math.max(0, Math.min(caret.at, caret.markdown.length));
	const params = new URLSearchParams({
		at: String(at),
		ctx: caret.markdown.slice(Math.max(0, at - CARET_CONTEXT_LENGTH), at),
	});
	return `${base}?${params.toString()}`;
}

export function webDocumentURL(origin: string, documentId: string): string {
	const base = origin.replace(/\/+$/, "");
	const url = new URL(`${base}/`);
	url.searchParams.set(DOC_QUERY_PARAM, documentId);
	return url.toString();
}

/**
 * Convex document ids are opaque tokens. Reject values that cannot be a query
 * argument, so `?doc=../x` never hits the backend.
 */
export function isPlausibleDocumentId(value: string): boolean {
	return /^[A-Za-z0-9_-]{16,128}$/.test(value);
}

export type DeepLinkResolution =
	| { kind: "wait" }
	| { kind: "open"; documentId: string }
	| { kind: "clear" }
	| { kind: "broken" };

/**
 * Decide what `?doc=` should do once the workspace and document list have
 * loaded. `access` is the share-state query: undefined still in flight, null
 * no access, object the signed-in user can open it (owner or grantee). A link
 * that opens nothing is `broken`; `clear` means there was no link.
 */
export function resolveDocumentDeepLink(args: {
	param: string | null;
	listedIds: ReadonlySet<string>;
	access: { role: string } | null | undefined;
}): DeepLinkResolution {
	if (args.param === null || args.param.length === 0) return { kind: "clear" };
	if (!isPlausibleDocumentId(args.param)) return { kind: "broken" };
	if (args.listedIds.has(args.param)) {
		return { kind: "open", documentId: args.param };
	}
	if (args.access === undefined) return { kind: "wait" };
	if (args.access !== null) return { kind: "open", documentId: args.param };
	return { kind: "broken" };
}
