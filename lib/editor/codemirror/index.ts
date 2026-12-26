export type { CodeMirrorEditorHandle } from "./editor";

export const SEARCH_EVENT = "recto:open-search";

export function dispatchOpenSearch(): void {
	window.dispatchEvent(new CustomEvent(SEARCH_EVENT));
}
