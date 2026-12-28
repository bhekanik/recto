import { afterEach, describe, expect, it, vi } from "vitest";

import { BLOCK_ACTIONS, INLINE_ACTIONS } from "@/components/format-actions";
import { FORMAT_EVENT } from "@/lib/editor/format";
import { SWITCH_MODE_EVENT } from "@/lib/events";
import { exportDocx, exportFile } from "@/lib/export/load";
import { ACTIONS, type ActionId } from "@/lib/keyboard/actions";
import { type ActionMapDeps, createActionMap } from "./action-map";

/**
 * Build a deps object where every callback / setter is a spy, so each test can
 * assert exactly which dependency an action invoked. Overrides let a test flip a
 * gate (isMobile / effectiveAiEnabled / canComment / ownership).
 */
function makeDeps(overrides: Partial<ActionMapDeps> = {}): ActionMapDeps {
	const undo = vi.fn();
	const redo = vi.fn();
	return {
		settings: {
			toggleAiEnabled: vi.fn(),
			toggleAiTransformMode: vi.fn(),
			toggleLint: vi.fn(),
			toggleLintCategory: vi.fn(),
			toggleReadingFont: vi.fn(),
			zoomIn: vi.fn(),
			zoomOut: vi.fn(),
			zoomReset: vi.fn(),
			toggleSpellcheck: vi.fn(),
			toggleSmartPaste: vi.fn(),
			toggleFormattingToolbar: vi.fn(),
			toggleTypewriter: vi.fn(),
			toggleFocusDim: vi.fn(),
			toggleFocusBlur: vi.fn(),
			toggleQuietChrome: vi.fn(),
			toggleSheet: vi.fn(),
			toggleCompactStatusBar: vi.fn(),
			toggleNotesPinned: vi.fn(),
			cycleFocusDimScope: vi.fn(),
			togglePreviewVariant: vi.fn(),
			toggleGoalStyle: vi.fn(),
			toggleGoalScope: vi.fn(),
			setTheme: vi.fn(),
			// biome-ignore lint/suspicious/noExplicitAny: a partial settings stub — only the methods the action map calls are exercised
		} as any,
		actions: {
			splitActivePane: vi.fn(),
			closeActivePane: vi.fn(),
			focusNextPane: vi.fn(),
			focusPrevPane: vi.fn(),
			focusDirection: vi.fn(),
			// biome-ignore lint/suspicious/noExplicitAny: a partial actions stub — only the methods the action map calls are exercised
		} as any,
		isMobile: false,
		getActiveMode: () => "rich",
		getController: () =>
			({ undo, redo }) as unknown as ReturnType<ActionMapDeps["getController"]>,
		handleCreate: vi.fn(),
		handleCheckpoint: vi.fn(),
		handleReindex: vi.fn(),
		getExportSource: vi.fn(() => ({ title: "T", markdown: "m" })),
		openFindReplace: vi.fn(),
		summonAiTransform: vi.fn(),
		summonAddComment: vi.fn(),
		addFlag: vi.fn(),
		goToNextIssue: vi.fn(),
		showWritingCheck: vi.fn(),
		stashInOverflow: vi.fn(),
		toggleGhost: vi.fn(),
		openAlternatives: vi.fn(),
		suggestAlternatives: vi.fn(),
		labReview: vi.fn(),
		labTrim: vi.fn(),
		effectiveAiEnabled: true,
		activeDocId: "doc1" as ActionMapDeps["activeDocId"],
		activeDocIsOwned: true,
		canComment: true,
		goToHeading: vi.fn(),
		openSwitcher: vi.fn(),
		renameDocument: vi.fn(),
		deleteDocument: vi.fn(),
		showShortcuts: vi.fn(),
		toggleTool: vi.fn(),
		showHistory: vi.fn(),
		reviewDraft: vi.fn(),
		findRelated: vi.fn(),
		toggleEmailPreview: vi.fn(),
		editEmailFields: vi.fn(),
		setShareDialogOpen: vi.fn(),
		setReviewOpen: vi.fn(),
		setStatusVisible: vi.fn(),
		setZen: vi.fn(),
		setGoalConfigOpen: vi.fn(),
		openInMacApp: vi.fn(),
		...overrides,
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("createActionMap", () => {
	it("registers Open in Recto app under Documents", () => {
		const def = ACTIONS.find((a) => a.id === "open-in-mac-app");
		expect(def).toMatchObject({
			label: "Open in Recto app",
			section: "Documents",
			aliases: ["mac", "desktop", "native"],
		});
	});

	it("has a handler for every declared ActionId (single source of truth)", () => {
		const map = createActionMap(makeDeps());
		for (const def of ACTIONS) {
			expect(typeof map[def.id]).toBe("function");
		}
		// And no extra/missing keys beyond the declared action ids.
		const ids = new Set(ACTIONS.map((a) => a.id));
		for (const key of Object.keys(map) as ActionId[]) {
			expect(ids.has(key)).toBe(true);
		}
		expect(Object.keys(map).length).toBe(ACTIONS.length);
	});

	it("routes simple actions to their dependency", () => {
		const deps = makeDeps();
		const map = createActionMap(deps);

		map["new-document"]();
		expect(deps.handleCreate).toHaveBeenCalledTimes(1);

		map["open-in-mac-app"]();
		expect(deps.openInMacApp).toHaveBeenCalledTimes(1);
		expect(deps.openInMacApp).toHaveBeenCalledWith("doc1");

		map.checkpoint();
		expect(deps.handleCheckpoint).toHaveBeenCalledTimes(1);

		map["find-replace"]();
		expect(deps.openFindReplace).toHaveBeenCalledTimes(1);

		map["toggle-outline"]();
		expect(deps.toggleTool).toHaveBeenCalledWith("outline");

		map["theme-aurora"]();
		expect(deps.settings.setTheme).toHaveBeenCalledWith("aurora");

		map["set-goal"]();
		expect(deps.setGoalConfigOpen).toHaveBeenCalledWith(true);
	});

	it("settings-toggle actions route to the settings hook (plan 018)", () => {
		const deps = makeDeps();
		const map = createActionMap(deps);

		map["toggle-transform-mode"]();
		expect(deps.settings.toggleAiTransformMode).toHaveBeenCalledTimes(1);

		map["toggle-lint"]();
		expect(deps.settings.toggleLint).toHaveBeenCalledTimes(1);
		map["toggle-lint-passive"]();
		expect(deps.settings.toggleLintCategory).toHaveBeenCalledWith("passive");
		map["toggle-lint-readability"]();
		expect(deps.settings.toggleLintCategory).toHaveBeenCalledWith(
			"readability",
		);
		map["toggle-lint-adverb"]();
		expect(deps.settings.toggleLintCategory).toHaveBeenCalledWith("adverb");
		map["toggle-lint-weasel"]();
		expect(deps.settings.toggleLintCategory).toHaveBeenCalledWith("weasel");
		expect(deps.settings.toggleLintCategory).toHaveBeenCalledTimes(4);
	});

	it("runs the writing check, its next issue and its Lab passes", () => {
		const deps = makeDeps();
		const map = createActionMap(deps);
		map["toggle-lint"]();
		map["writing-check"]();
		map["next-issue"]();
		map["lab-proofread"]();
		map["lab-tone"]();
		map["lab-metaphors"]();
		expect(deps.settings.toggleLint).toHaveBeenCalledTimes(1);
		expect(deps.toggleTool).toHaveBeenCalledWith("check");
		expect(deps.goToNextIssue).toHaveBeenCalledTimes(1);
		expect(deps.labReview).toHaveBeenNthCalledWith(1, "proofread");
		expect(deps.labReview).toHaveBeenNthCalledWith(2, "tone");
		expect(deps.labReview).toHaveBeenNthCalledWith(3, "metaphors");
	});

	it("shows the advice when a check is turned on, and not when it is turned off", () => {
		const off = makeDeps();
		createActionMap(off)["toggle-spellcheck"]();
		createActionMap(off)["toggle-lint"]();
		expect(off.showWritingCheck).toHaveBeenCalledTimes(2);
		const on = makeDeps();
		on.settings.spellcheck = true;
		on.settings.lint = true;
		createActionMap(on)["toggle-spellcheck"]();
		createActionMap(on)["toggle-lint"]();
		expect(on.showWritingCheck).not.toHaveBeenCalled();
	});

	it("toggles the sheet, status controls and notes pin from the palette", () => {
		const deps = makeDeps();
		const map = createActionMap(deps);
		map["toggle-sheet"]();
		map["toggle-compact-status"]();
		map["toggle-notes-pin"]();
		expect(deps.settings.toggleSheet).toHaveBeenCalledOnce();
		expect(deps.settings.toggleCompactStatusBar).toHaveBeenCalledOnce();
		expect(deps.settings.toggleNotesPinned).toHaveBeenCalledOnce();
	});
	it("focus blur and quiet chrome toggle their settings", () => {
		const deps = makeDeps();
		const map = createActionMap(deps);
		map["toggle-focus-blur"]();
		expect(deps.settings.toggleFocusBlur).toHaveBeenCalledTimes(1);
		map["toggle-quiet-chrome"]();
		expect(deps.settings.toggleQuietChrome).toHaveBeenCalledTimes(1);
	});

	it("download-mac-app fetches the latest release's disk image", () => {
		const assign = vi.fn();
		vi.stubGlobal("location", { ...window.location, assign });
		try {
			createActionMap(makeDeps())["download-mac-app"]();
			expect(assign).toHaveBeenCalledWith(
				"https://github.com/bhekanik/recto/releases/latest/download/Recto.dmg",
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("view-source opens the repository in a new tab", () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		try {
			createActionMap(makeDeps())["view-source"]();
			expect(open).toHaveBeenCalledWith(
				"https://github.com/bhekanik/recto",
				"_blank",
				"noopener,noreferrer",
			);
		} finally {
			open.mockRestore();
		}
	});

	it("flags: drop one, show the notes", () => {
		const deps = makeDeps();
		const map = createActionMap(deps);
		map["add-flag"]();
		map["toggle-notes"]();
		expect(deps.addFlag).toHaveBeenCalledTimes(1);
		expect(deps.toggleTool).toHaveBeenCalledWith("notes");
	});

	it("Format actions fire the toolbar's command at the active editor", () => {
		const commands: string[] = [];
		const listener = (event: Event) =>
			commands.push((event as CustomEvent<{ command: string }>).detail.command);
		window.addEventListener(FORMAT_EVENT, listener);
		const map = createActionMap(makeDeps());
		map["format-bold"]();
		map["format-h2"]();
		map["format-codeBlock"]();
		window.removeEventListener(FORMAT_EVENT, listener);
		expect(commands).toEqual(["bold", "h2", "codeBlock"]);
	});

	it("Code block shows no chord: ⌘⌥C is Copy as Markdown", () => {
		const codeBlock = ACTIONS.find((a) => a.id === "format-codeBlock");
		const copyMarkdown = ACTIONS.find((a) => a.id === "copy-markdown");
		expect(codeBlock?.shortcut).toEqual({ mac: "", other: "" });
		expect(copyMarkdown?.shortcut.mac).toBe("⌘⌥C");
	});

	it("every toolbar button has a Format action in the palette", () => {
		const ids = new Set(ACTIONS.map((a) => a.id));
		for (const action of [...INLINE_ACTIONS, ...BLOCK_ACTIONS]) {
			expect(ids.has(`format-${action.command}`)).toBe(true);
		}
	});

	it("history actions go through the live controller and panel", () => {
		const undo = vi.fn();
		const redo = vi.fn();
		const deps = makeDeps({
			getController: () =>
				({ undo, redo }) as unknown as ReturnType<
					ActionMapDeps["getController"]
				>,
		});
		const map = createActionMap(deps);

		map.undo();
		expect(undo).toHaveBeenCalledTimes(1);
		map.redo();
		expect(redo).toHaveBeenCalledTimes(1);

		map["undo-tree"]();
		expect(deps.showHistory).toHaveBeenCalledWith("tree");
		map["version-history"]();
		expect(deps.showHistory).toHaveBeenCalledWith("versions");
	});

	it("go-to-heading opens the headings palette scope", () => {
		const deps = makeDeps();
		const map = createActionMap(deps);
		map["go-to-heading"]();
		expect(deps.goToHeading).toHaveBeenCalledTimes(1);
	});

	it("mode actions dispatch the SWITCH_MODE_EVENT", () => {
		const map = createActionMap(makeDeps({ getActiveMode: () => "rich" }));
		const seen: string[] = [];
		const onSwitch = (e: Event) => {
			seen.push((e as CustomEvent<{ mode: string }>).detail.mode);
		};
		window.addEventListener(SWITCH_MODE_EVENT, onSwitch);
		try {
			map["mode-raw"]();
			map["cycle-next"](); // rich -> next in the mode ring
			expect(seen[0]).toBe("raw");
			expect(seen.length).toBe(2);
		} finally {
			window.removeEventListener(SWITCH_MODE_EVENT, onSwitch);
		}
	});

	it("splits are no-ops on mobile (guard preserved)", () => {
		const deps = makeDeps({ isMobile: true });
		const map = createActionMap(deps);
		map["split-v"]();
		map["split-h"]();
		expect(deps.actions.splitActivePane).not.toHaveBeenCalled();
	});

	it("splits run when not mobile", () => {
		const deps = makeDeps({ isMobile: false });
		const map = createActionMap(deps);
		map["split-v"]();
		expect(deps.actions.splitActivePane).toHaveBeenCalledWith("horizontal");
		map["split-h"]();
		expect(deps.actions.splitActivePane).toHaveBeenCalledWith("vertical");
	});

	it("AI actions are gated behind effectiveAiEnabled", () => {
		const off = makeDeps({ effectiveAiEnabled: false });
		const offMap = createActionMap(off);
		offMap["ai-transform"]();
		offMap["ai-critique"]();
		offMap["ai-related"]();
		offMap["ai-reindex"]();
		expect(off.summonAiTransform).not.toHaveBeenCalled();
		expect(off.reviewDraft).not.toHaveBeenCalled();
		expect(off.findRelated).not.toHaveBeenCalled();
		expect(off.handleReindex).not.toHaveBeenCalled();

		const on = makeDeps({ effectiveAiEnabled: true });
		const onMap = createActionMap(on);
		onMap["ai-transform"]();
		onMap["ai-critique"]();
		onMap["ai-related"]();
		onMap["ai-reindex"]();
		expect(on.summonAiTransform).toHaveBeenCalledTimes(1);
		expect(on.reviewDraft).toHaveBeenCalledTimes(1);
		expect(on.findRelated).toHaveBeenCalledTimes(1);
		expect(on.handleReindex).toHaveBeenCalledTimes(1);
	});

	it("comment actions are gated behind canComment", () => {
		const off = makeDeps({ canComment: false });
		const offMap = createActionMap(off);
		offMap["toggle-comments"]();
		offMap["add-comment"]();
		expect(off.toggleTool).not.toHaveBeenCalled();
		expect(off.summonAddComment).not.toHaveBeenCalled();

		const on = makeDeps({ canComment: true });
		const onMap = createActionMap(on);
		onMap["toggle-comments"]();
		onMap["add-comment"]();
		expect(on.toggleTool).toHaveBeenCalledWith("comments");
		expect(on.summonAddComment).toHaveBeenCalledTimes(1);
	});

	it("sharing/review actions require an owned active doc", () => {
		const notOwned = makeDeps({ activeDocIsOwned: false });
		const notOwnedMap = createActionMap(notOwned);
		notOwnedMap["manage-sharing"]();
		notOwnedMap["review-surface"]();
		expect(notOwned.setShareDialogOpen).not.toHaveBeenCalled();
		expect(notOwned.setReviewOpen).not.toHaveBeenCalled();

		const noDoc = makeDeps({ activeDocId: null });
		const noDocMap = createActionMap(noDoc);
		noDocMap["manage-sharing"]();
		expect(noDoc.setShareDialogOpen).not.toHaveBeenCalled();

		const owned = makeDeps({
			activeDocIsOwned: true,
			activeDocId: "d" as ActionMapDeps["activeDocId"],
		});
		const ownedMap = createActionMap(owned);
		ownedMap["manage-sharing"]();
		ownedMap["review-surface"]();
		expect(owned.setShareDialogOpen).toHaveBeenCalledWith(true);
		expect(owned.setReviewOpen).toHaveBeenCalledWith(true);
	});

	it("open-in-mac-app is a no-op without an active document", () => {
		const openInMacApp = vi.fn();
		const map = createActionMap(makeDeps({ openInMacApp, activeDocId: null }));
		map["open-in-mac-app"]();
		expect(openInMacApp).not.toHaveBeenCalled();
	});

	it("export actions only run when there is an export source", () => {
		const none = makeDeps({ getExportSource: vi.fn(() => null) });
		const noneMap = createActionMap(none);
		// Should not throw and should be harmless no-ops.
		expect(() => {
			noneMap["export-md"]();
			noneMap["export-html"]();
		}).not.toThrow();
	});
	it("Overflow acts only on the writer's own document", () => {
		const owned = makeDeps({ activeDocIsOwned: true });
		createActionMap(owned)["toggle-overflow"]();
		createActionMap(owned)["stash-in-overflow"]();
		expect(owned.toggleTool).toHaveBeenCalledWith("overflow");
		expect(owned.stashInOverflow).toHaveBeenCalledTimes(1);
		const shared = makeDeps({ activeDocIsOwned: false });
		createActionMap(shared)["toggle-overflow"]();
		createActionMap(shared)["stash-in-overflow"]();
		expect(shared.toggleTool).not.toHaveBeenCalled();
		expect(shared.stashInOverflow).not.toHaveBeenCalled();
	});
	it("copies the source for Copy Markdown and the reader's text for other exports", async () => {
		const writes: string[] = [];
		Object.defineProperty(globalThis.navigator, "clipboard", {
			configurable: true,
			value: { writeText: async (text: string) => writes.push(text) },
		});
		const deps = makeDeps({
			getExportSource: () => ({
				title: "Draft",
				markdown: "Keep. Keep.",
				sourceMarkdown: "Keep. Ghost. Keep.",
			}),
		});
		createActionMap(deps)["copy-markdown"]();
		await vi.waitFor(() => expect(writes).toEqual(["Keep. Ghost. Keep."]));
	});

	it("runs the Lab only with effective AI on the writer's own document", () => {
		const on = makeDeps();
		const map = createActionMap(on);
		map["lab-trim-10"]();
		map["lab-trim-50"]();
		map["lab-voice"]();
		map["ai-alternatives"]();
		expect(on.labTrim).toHaveBeenNthCalledWith(1, 10);
		expect(on.labTrim).toHaveBeenNthCalledWith(2, 50);
		expect(on.labReview).toHaveBeenCalledWith("voice");
		expect(on.suggestAlternatives).toHaveBeenCalledTimes(1);

		for (const gate of [
			{ effectiveAiEnabled: false },
			{ activeDocIsOwned: false },
		]) {
			const off = makeDeps(gate);
			const offMap = createActionMap(off);
			for (const id of [
				"lab-opening",
				"lab-clarity",
				"lab-voice",
				"lab-trim-10",
				"lab-trim-20",
				"lab-trim-30",
				"lab-trim-50",
				"ai-alternatives",
			] as const) {
				offMap[id]();
			}
			expect(off.labTrim).not.toHaveBeenCalled();
			expect(off.labReview).not.toHaveBeenCalled();
			expect(off.suggestAlternatives).not.toHaveBeenCalled();
		}
	});

	it("keeps history, renaming and deleting to the owner", () => {
		const run = (deps: ActionMapDeps) => {
			const map = createActionMap(deps);
			map["version-history"]();
			map["undo-tree"]();
			map["rename-document"]();
			map["delete-document"]();
		};
		const reviewer = makeDeps({ activeDocIsOwned: false });
		run(reviewer);
		expect(reviewer.showHistory).not.toHaveBeenCalled();
		expect(reviewer.renameDocument).not.toHaveBeenCalled();
		expect(reviewer.deleteDocument).not.toHaveBeenCalled();
		const owner = makeDeps();
		run(owner);
		expect(owner.showHistory).toHaveBeenCalledTimes(2);
		expect(owner.renameDocument).toHaveBeenCalledTimes(1);
		expect(owner.deleteDocument).toHaveBeenCalledTimes(1);
	});

	it("names no internal words in any palette label", () => {
		const internal =
			/\btoggle\b|\bmode\b|\blint\b|\blab\b|\bpane\b|checkpoint|index|transform|\bAI\b/i;
		const labels = ACTIONS.filter((a) => a.inPalette !== false).flatMap((a) =>
			a.toggle ? [a.label, a.toggle.whenOn, a.toggle.whenOff] : [a.label],
		);
		expect(labels.filter((label) => internal.test(label))).toEqual([]);
	});

	it("invokes clipboard copy synchronously inside the user gesture for copy-markdown and copy-rich", async () => {
		let wroteTextSync = false;
		let wroteItemSync = false;
		const writeText = vi.fn(async () => {
			wroteTextSync = true;
		});
		const write = vi.fn(async () => {
			wroteItemSync = true;
		});
		const prevClipboard = Object.getOwnPropertyDescriptor(
			navigator,
			"clipboard",
		);
		const prevClipboardItem = Object.getOwnPropertyDescriptor(
			globalThis,
			"ClipboardItem",
		);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText, write },
		});
		class FakeClipboardItem {
			items: Record<string, Blob | Promise<Blob>>;
			constructor(items: Record<string, Blob | Promise<Blob>>) {
				this.items = items;
			}
		}
		Object.defineProperty(globalThis, "ClipboardItem", {
			configurable: true,
			value: FakeClipboardItem,
		});
		try {
			const map = createActionMap(makeDeps());
			map["copy-markdown"]();
			expect(writeText).toHaveBeenCalledTimes(1);
			expect(wroteTextSync).toBe(true);

			map["copy-rich"]();
			expect(write).toHaveBeenCalledTimes(1);
			expect(wroteItemSync).toBe(true);
			await new Promise((resolve) => setTimeout(resolve, 0));
		} finally {
			if (prevClipboard) {
				Object.defineProperty(navigator, "clipboard", prevClipboard);
			}
			if (prevClipboardItem) {
				Object.defineProperty(globalThis, "ClipboardItem", prevClipboardItem);
			} else {
				delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
			}
		}
	});

	it("shows a toast instead of throwing an unhandled rejection when lazy export fails", async () => {
		const toasts: Array<{ message: string; kind?: string }> = [];
		const onToast = (event: Event) => {
			toasts.push(
				(event as CustomEvent<{ message: string; kind?: string }>).detail,
			);
		};
		window.addEventListener("recto:toast", onToast);
		const fileSpy = vi
			.spyOn(exportFile, "load")
			.mockRejectedValue(new Error("network failed"));
		const docxSpy = vi
			.spyOn(exportDocx, "load")
			.mockRejectedValue(new Error("network failed"));
		try {
			const map = createActionMap(makeDeps());
			map["export-md"]();
			map["export-html"]();
			map["export-docx"]();
			await vi.waitFor(() => expect(toasts.length).toBe(3));
			for (const entry of toasts) {
				expect(entry.kind).toBe("error");
				expect(entry.message).toContain("Export did not load");
			}
		} finally {
			window.removeEventListener("recto:toast", onToast);
			fileSpy.mockRestore();
			docxSpy.mockRestore();
		}
	});
});
