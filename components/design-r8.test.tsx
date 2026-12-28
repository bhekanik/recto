import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AssistPanel } from "@/components/ai/assist-panel";
import { NotesPanel } from "@/components/flags/notes-panel";
import { CheckPanel } from "@/components/proofing/check-panel";
import { StatusDisplay } from "@/components/view-menu";
import { publishCheck } from "@/lib/proofing/active-check";
import { StudioSettingsProvider } from "@/lib/studio/settings-context";
import {
	READING_SCALE_MAX,
	READING_SCALE_MIN,
} from "@/lib/studio/settings-schema";
import type { StudioSettingsApi } from "@/lib/studio/use-studio-settings";

function fakeSettings(
	overrides: Partial<StudioSettingsApi> = {},
): StudioSettingsApi {
	return {
		theme: "twilight",
		setTheme: vi.fn(),
		appearance: "dark",
		setAppearance: vi.fn(),
		readingFont: "serif",
		setReadingFont: vi.fn(),
		toggleReadingFont: vi.fn(),
		readingScale: 1,
		zoomIn: vi.fn(),
		zoomOut: vi.fn(),
		zoomReset: vi.fn(),
		compactStatusBar: false,
		toggleCompactStatusBar: vi.fn(),
		showsSheet: false,
		toggleSheet: vi.fn(),
		formattingToolbar: false,
		toggleFormattingToolbar: vi.fn(),
		typewriter: false,
		toggleTypewriter: vi.fn(),
		focusDim: false,
		toggleFocusDim: vi.fn(),
		focusDimScope: "paragraph",
		setFocusDimScope: vi.fn(),
		focusBlur: false,
		toggleFocusBlur: vi.fn(),
		quietChrome: false,
		toggleQuietChrome: vi.fn(),
		spellcheck: true,
		toggleSpellcheck: vi.fn(),
		lint: true,
		toggleLint: vi.fn(),
		lintCategories: {
			passive: true,
			readability: true,
			adverb: true,
			weasel: true,
		},
		toggleLintCategory: vi.fn(),
		englishVariety: "auto",
		setEnglishVariety: vi.fn(),
		readingAudience: "general",
		setReadingAudience: vi.fn(),
		dictionary: [],
		addToDictionary: vi.fn(),
		removeFromDictionary: vi.fn(),
		checksOff: [],
		setCheckOff: vi.fn(),
		smartPaste: true,
		toggleSmartPaste: vi.fn(),
		aiEnabled: true,
		toggleAiEnabled: vi.fn(),
		aiTransformMode: "pending",
		toggleAiTransformMode: vi.fn(),
		diffGranularity: "word",
		toggleDiffGranularity: vi.fn(),
		diffLayout: "inline",
		toggleDiffLayout: vi.fn(),
		wordGoalTarget: 0,
		setWordGoalTarget: vi.fn(),
		dailyGoalTarget: 0,
		setDailyGoalTarget: vi.fn(),
		wordGoalKind: "target",
		setWordGoalKind: vi.fn(),
		goalScope: "document",
		setGoalScope: vi.fn(),
		goalStyle: "ring",
		setGoalStyle: vi.fn(),
		sideTool: null,
		setSideTool: vi.fn(),
		notesPinned: false,
		toggleNotesPinned: vi.fn(),
		...overrides,
	} as StudioSettingsApi;
}

describe("Round 8 web UI fixes", () => {
	let root: ReturnType<typeof createRoot> | null = null;
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

	afterEach(async () => {
		await act(async () => root?.unmount());
		root = null;
		publishCheck(null);
		document.body.replaceChildren();
	});

	async function render(node: React.ReactNode) {
		const host = document.body.appendChild(document.createElement("div"));
		root = createRoot(host);
		await act(async () => root?.render(node));
		return host;
	}

	it("omits duplicate Aa trigger in StatusDisplay and keeps visible labels inside accessible names", async () => {
		const host = await render(
			<StatusDisplay
				settings={fakeSettings({ readingScale: READING_SCALE_MIN })}
				darkPalettes
				statusVisible
				zen={false}
				canSplit
				onRun={vi.fn()}
			/>,
		);
		expect(host.textContent).not.toContain("Aa");
		const serifBtn = [...host.querySelectorAll("button")].find(
			(b) => b.textContent === "Serif",
		);
		expect(serifBtn?.getAttribute("aria-label")).toBe(
			"Serif, switch to sans-serif",
		);
		const pctBtn = [...host.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("%"),
		);
		expect(pctBtn?.getAttribute("aria-label")).toBe(
			`${Math.round(READING_SCALE_MIN * 100)}%, reset text size`,
		);
		const decBtn = host.querySelector(
			'button[aria-label="Decrease text size"]',
		);
		expect(decBtn?.getAttribute("title")).toBe("Minimum text size");
		expect(decBtn?.hasAttribute("disabled")).toBe(true);

		const compactHost = await render(
			<StatusDisplay
				settings={fakeSettings({
					compactStatusBar: true,
					readingScale: READING_SCALE_MAX,
				})}
				darkPalettes
				statusVisible
				zen={false}
				canSplit
				onRun={vi.fn()}
			/>,
		);
		expect(compactHost.innerHTML).toBe("");
	});

	it("includes visible percentage in Assist shorten aria-label and offers Manage sharing when shared", async () => {
		const onManageShare = vi.fn();
		const host = await render(
			<AssistPanel
				availability="ready"
				onCheckAgain={null}
				busy={false}
				reviewFirst
				result={null}
				savedKeyLast4="1234"
				onBack={vi.fn()}
				onReviewFirstChange={vi.fn()}
				onRun={vi.fn()}
				onManageKey={vi.fn()}
			/>,
		);
		const tenBtn = [...host.querySelectorAll("button")].find(
			(b) => b.textContent === "10%",
		);
		expect(tenBtn?.getAttribute("aria-label")).toBe("10%, shorten by a tenth");

		await act(async () => root?.unmount());
		root = null;
		document.body.replaceChildren();

		const sharedHost = await render(
			<AssistPanel
				availability="shared"
				onCheckAgain={null}
				busy={false}
				reviewFirst
				result={null}
				savedKeyLast4="1234"
				onBack={vi.fn()}
				onReviewFirstChange={vi.fn()}
				onRun={vi.fn()}
				onManageKey={vi.fn()}
				onManageShare={onManageShare}
			/>,
		);
		const shareBtn = [...sharedHost.querySelectorAll("button")].find(
			(b) => b.textContent === "Manage sharing",
		);
		expect(shareBtn).toBeTruthy();
		await act(async () => shareBtn?.click());
		expect(onManageShare).toHaveBeenCalledTimes(1);
	});

	it("hides Keep notes open on mobile and styles pressed state on desktop", async () => {
		const mobile = await render(
			<NotesPanel
				canPin={false}
				pinned={false}
				onTogglePin={vi.fn()}
				flags={[]}
				onGoTo={vi.fn()}
				onResolve={vi.fn()}
			/>,
		);
		expect(mobile.textContent).not.toContain("Keep notes open");

		await act(async () => root?.unmount());
		root = null;
		document.body.replaceChildren();

		const desktop = await render(
			<NotesPanel
				canPin
				pinned
				onTogglePin={vi.fn()}
				flags={[]}
				onGoTo={vi.fn()}
				onResolve={vi.fn()}
			/>,
		);
		const pinBtn = [...desktop.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Keep notes open"),
		);
		expect(pinBtn?.getAttribute("aria-pressed")).toBe("true");
		expect(pinBtn?.className).toContain(
			"aria-pressed:bg-[var(--color-accent-wash)]",
		);
	});

	it("shows Try again when writing check fails and explains disabled piece language in Preview", async () => {
		const retry = vi.fn();
		publishCheck({
			documentId: "doc",
			issues: [],
			dismissed: 0,
			dismissalsKey: null,
			stats: null,
			engine: "unavailable",
			surface: null,
			beforeFix: vi.fn(),
			retry,
		});
		const settings = fakeSettings();
		const host = await render(
			<StudioSettingsProvider value={settings}>
				<CheckPanel
					isPreview={false}
					canRewrite
					onPieceLanguageChange={vi.fn()}
					onGoTo={vi.fn()}
				/>
			</StudioSettingsProvider>,
		);
		const retryBtn = [...host.querySelectorAll("button")].find(
			(b) => b.textContent === "Try again",
		);
		expect(retryBtn).toBeTruthy();
		await act(async () => retryBtn?.click());
		expect(retry).toHaveBeenCalledTimes(1);

		await act(async () => root?.unmount());
		root = null;
		document.body.replaceChildren();

		const previewHost = await render(
			<StudioSettingsProvider
				value={fakeSettings({ spellcheck: false, lint: false })}
			>
				<CheckPanel
					isPreview
					canRewrite
					onPieceLanguageChange={vi.fn()}
					onGoTo={vi.fn()}
				/>
			</StudioSettingsProvider>,
		);
		expect(previewHost.textContent).toContain(
			"Switch out of Preview to change this piece's language.",
		);
	});
});
