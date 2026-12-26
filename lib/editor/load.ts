import { lazyModule } from "@/lib/loading/lazy-module";
import type { Mode } from "@/lib/modes/types";

export const liveBridge = lazyModule(() => import("@/lib/bridge/coordinator"));

export const richEditor = lazyModule(async () => {
	const [editor] = await Promise.all([
		import("@/lib/editor/milkdown"),
		liveBridge.load(),
	]);
	return editor;
});

export const codeEditor = lazyModule(async () => {
	const [editor] = await Promise.all([
		import("@/lib/editor/codemirror/editor"),
		liveBridge.load(),
	]);
	return editor;
});

export const previewPane = lazyModule(() => import("@/lib/editor/preview"));

export function loadEditors() {
	return Promise.allSettled([
		richEditor.load(),
		codeEditor.load(),
		previewPane.load(),
	]);
}

export function editorForMode(mode: Mode) {
	if (mode === "preview") return previewPane;
	return mode === "rich" ? richEditor : codeEditor;
}
