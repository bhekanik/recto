import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CheckSurface } from "@/lib/editor/checks";
import { pickCheck } from "@/lib/editor/checks";
import { EDITOR_CHANGE_EVENT } from "@/lib/events";
import {
	closeIssue,
	openNextIssue,
	publishCheck,
} from "@/lib/proofing/active-check";
import type { DraftStats, Issue } from "@/lib/proofing/types";
import { StudioSettingsProvider } from "@/lib/studio/settings-context";
import { DEFAULTS } from "@/lib/studio/settings-schema";
import type { StudioSettingsApi } from "@/lib/studio/use-studio-settings";
import type { ToastDetail } from "@/lib/ui/toast";
import type { Rewrites } from "@/lib/writing/rewrites";
import { CheckPanel } from "./check-panel";
import { IssueCard } from "./issue-card";
import type { RewriteSource } from "./rewrite-list";

const issue = (text: string, part: Partial<Issue> = {}): Issue => ({
	id: text,
	key: `key-${text}`,
	rule: "SpellCheck",
	category: "spelling",
	message: `“${text}” is not in the dictionary.`,
	text,
	from: 0,
	to: text.length,
	fixes: [{ from: 0, to: text.length, text: "the" }],
	...part,
});

const FIRST = issue("teh");
const SECOND = issue("could of", {
	rule: "ModalOf",
	category: "grammar",
	message: "Use have.",
});

const ADVERB = issue("really", {
	rule: "adverb",
	category: "adverb",
	from: 20,
	to: 26,
	fixes: [{ from: 19, to: 26, text: "" }],
});

let root: Root;
const editor = document.createElement("div");
const pick = (
	{ id }: Issue,
	by: "click" | "hover" = "click",
	from: HTMLElement = editor,
) => pickCheck({ id, by, editor: from });
let surface: CheckSurface;
const addToDictionary = vi.fn();
const setCheckOff = vi.fn();
const toggleSpellcheck = vi.fn();
const toggleLint = vi.fn();
const panel = (
	part: Partial<StudioSettingsApi> = {},
	rewriting?: RewriteSource,
) => (
	<StudioSettingsProvider
		value={
			{
				...DEFAULTS,
				spellcheck: true,
				addToDictionary,
				setCheckOff,
				toggleSpellcheck,
				toggleLint,
				...part,
			} as unknown as StudioSettingsApi
		}
	>
		<IssueCard rewriting={rewriting} />
		<CheckPanel canRewrite isPreview={false} onGoTo={(go) => go()} />
	</StudioSettingsProvider>
);

const CARD = "[data-slot=popover-content]";
const button = (name: string) =>
	[...document.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
const press = (name: string) =>
	act(async () => {
		const target = button(name);
		if (!target) throw new Error(`No button called ${name}`);
		target.click();
	});
const STATS: DraftStats = {
	characters: 20,
	letters: 16,
	words: 4,
	sentences: 1,
	paragraphs: 1,
	hard: 0,
	veryHard: 0,
	grade: 5,
};
const publish = (issues: Issue[], stats: DraftStats | null = STATS) =>
	publishCheck({
		documentId: "doc",
		issues,
		stats,
		dismissed: 0,
		dismissalsKey: "writer:document",
		engine: "ready",
		surface,
		beforeFix: () => {},
	});

beforeEach(async () => {
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
	const stored = new Map<string, string>();
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => stored.get(key) ?? null,
			setItem: (key: string, value: string) => stored.set(key, value),
			removeItem: (key: string) => stored.delete(key),
		},
	});
	vi.clearAllMocks();
	surface = {
		read: () => null,
		clear: () => {},
		replace: vi.fn(() => true),
		reveal: vi.fn(() => true),
		rangeIn: () => null,
		rect: () => new DOMRect(10, 10, 20, 10),
		element: () => editor,
		next: (among) => [FIRST.id, SECOND.id].find((id) => among.has(id)) ?? null,
	};
	const container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	await act(async () => {
		publish([FIRST, SECOND]);
		root.render(panel());
	});
});

afterEach(async () => {
	await act(async () => {
		publishCheck(null);
		root.unmount();
	});
	document.body.innerHTML = "";
});

const card = () => document.querySelector("[data-slot=popover-content]");

describe("the correction card", () => {
	it.each([
		"hover",
		"click",
	] as const)("ignores a %s on the same word in a pane that is not in use", async (by) => {
		await act(async () => pick(FIRST, by, document.createElement("div")));
		expect(document.querySelector(CARD)).toBeNull();
		await act(async () => pick(FIRST, by));
		expect(button("the")).toBeDefined();
	});

	it("opens on the word that was clicked and applies its fix", async () => {
		await act(async () => pick(FIRST));
		expect(card()?.textContent).toContain("“teh” is not in the dictionary.");
		await act(async () => {
			card()?.querySelector<HTMLButtonElement>(".bg-primary")?.click();
		});
		expect(surface.replace).toHaveBeenCalledWith(FIRST, FIRST.fixes[0]);
		expect(card()).toBeNull();
	});

	it("shows the example of a style note", async () => {
		const example = {
			before: "It was really cold.",
			after: "It was freezing.",
		};
		publish([{ ...ADVERB, example }]);
		await act(async () => pick(ADVERB));
		expect(document.body.textContent).toContain(
			"For example, “It was really cold.” becomes “It was freezing.”",
		);
	});

	it("moves on to the next issue when it was opened from the keyboard", async () => {
		await act(async () => {
			openNextIssue();
		});
		await act(async () => {
			card()?.querySelector<HTMLButtonElement>(".bg-primary")?.click();
		});
		expect(card()?.textContent).toContain("Use have.");
	});

	it("explains itself when the words changed before the fix", async () => {
		vi.mocked(surface.replace).mockReturnValue(false);
		const said: string[] = [];
		const listen = (event: Event) =>
			said.push((event as CustomEvent<{ message: string }>).detail.message);
		window.addEventListener("recto:toast", listen);
		await act(async () => pick(FIRST));
		await act(async () => {
			card()?.querySelector<HTMLButtonElement>(".bg-primary")?.click();
		});
		window.removeEventListener("recto:toast", listen);
		expect(said).toEqual([
			"Nothing was replaced. Edit these words in the draft.",
		]);
	});

	it("adds an unknown word to the dictionary", async () => {
		await act(async () => pick(FIRST));
		await press("Add to dictionary");
		expect(addToDictionary).toHaveBeenCalledWith("teh");
	});

	it("turns off a grammar check, and never offers that for spelling", async () => {
		await act(async () => pick(FIRST));
		expect(button("Turn off this check")).toBeUndefined();
		await act(async () => pick(SECOND));
		await press("Turn off this check");
		expect(setCheckOff).toHaveBeenCalledWith("ModalOf", true);
	});
});

describe("suggested rewrites", () => {
	const VAGUE = issue("things", {
		rule: "filler",
		category: "weasel",
		message: "“things” is vague.",
		fixes: [],
	});
	const rewrites = {
		documentId: "doc",
		draft: "These things exist.",
		passage: "These things exist.",
		from: 0,
		texts: ["Desire exists.", "Both exist."],
	};
	const ask = vi.fn(
		async (_: Issue): Promise<Rewrites | null> => structuredClone(rewrites),
	);
	const recall = vi.fn((_: Issue): Rewrites | null => null);
	const isCurrent = vi.fn((_: Rewrites) => true);
	const apply = vi.fn(() => true);
	const turnOn = vi.fn();
	const open = async (availability: RewriteSource["availability"]) => {
		ask.mockClear();
		recall.mockReset();
		recall.mockReturnValue(null);
		isCurrent.mockReset();
		isCurrent.mockReturnValue(true);
		await act(async () => {
			publish([VAGUE, FIRST]);
			root.render(
				panel({}, { availability, turnOn, ask, recall, isCurrent, apply }),
			);
		});
		await act(async () => pick(VAGUE));
	};
	const inCard = (name: string) =>
		act(async () => {
			const target = [...(card()?.querySelectorAll("button") ?? [])].find(
				(candidate) => candidate.textContent === name,
			);
			if (!target) throw new Error(`No ${name} in the card`);
			target.click();
		});

	const settle = () => act(() => vi.advanceTimersByTimeAsync(300));

	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("shows them after a click, without taking the focus", async () => {
		await open("ready");
		const focused = document.activeElement;
		await settle();
		expect(ask).toHaveBeenCalledExactlyOnceWith(VAGUE, { isQuiet: true });
		expect(card()?.textContent).toContain("Desire exists.");
		expect(document.activeElement).toBe(focused);
		await inCard("Both exist.");
		expect(apply).toHaveBeenCalledWith(rewrites, "Both exist.");
		expect(card()).toBeNull();
	});

	it("shows the words without their marks, and uses them with the marks", async () => {
		const bold = {
			documentId: "doc",
			draft: "**These things exist. They** do.",
			passage: "**These things exist.",
			from: 0,
			texts: ["**Both exist.**"],
		};
		await open("ready");
		ask.mockResolvedValueOnce(bold);
		await settle();
		await inCard("Both exist.");
		expect(apply).toHaveBeenLastCalledWith(bold, "**Both exist.**");
	});

	it("sends nothing when the writer goes on typing at once", async () => {
		await open("ready");
		await act(async () => closeIssue());
		await settle();
		expect(ask).not.toHaveBeenCalled();
	});

	it("waits for a button when the card opened without a click", async () => {
		await open("ready");
		await act(async () => closeIssue());
		await act(async () => pick(VAGUE, "hover"));
		await settle();
		expect(ask).not.toHaveBeenCalled();
		await inCard("Suggest a rewrite");
		await settle();
		expect(ask).toHaveBeenCalledExactlyOnceWith(VAGUE, { isQuiet: false });
		expect(document.activeElement?.textContent).toBe("Desire exists.");
	});

	it("asks for the next word when the first answer is in", async () => {
		const OTHER = issue("stuff", { ...VAGUE, id: "stuff", text: "stuff" });
		await open("ready");
		let answer: (rewrites: Rewrites) => void = () => {};
		ask.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		await act(async () => publish([VAGUE, OTHER]));
		await settle();
		await act(async () => pick(OTHER));
		await settle();
		expect(ask).toHaveBeenCalledOnce();
		await act(async () => answer({ ...rewrites, texts: ["Old answer."] }));
		await settle();
		expect(ask).toHaveBeenLastCalledWith(OTHER, { isQuiet: true });
		expect(card()?.textContent).toContain("Desire exists.");
	});

	it("offers the button when a rewrite was refused", async () => {
		await open("ready");
		await settle();
		apply.mockReturnValueOnce(false);
		await inCard("Both exist.");
		await settle();
		expect(ask).toHaveBeenCalledOnce();
		expect(card()?.textContent).not.toContain("Both exist.");
		await inCard("Suggest a rewrite");
		await settle();
		expect(card()?.textContent).toContain("Both exist.");
	});

	const change = (documentId = "doc") =>
		act(async () => {
			window.dispatchEvent(
				new CustomEvent(EDITOR_CHANGE_EVENT, { detail: { documentId } }),
			);
		});
	it("keeps the rewrites when a new check reads the same draft", async () => {
		await open("ready");
		await settle();
		await act(async () => publish([{ ...VAGUE }, FIRST]));
		await inCard("Both exist.");
		expect(apply).toHaveBeenLastCalledWith(rewrites, "Both exist.");
	});

	it("shows known rewrites again after a change only when the word is clicked", async () => {
		await open("ready");
		await settle();
		recall.mockClear();
		recall.mockReturnValue(rewrites);
		await change();
		await change();
		await act(async () => publish([{ ...VAGUE }, FIRST]));
		await settle();
		expect(recall).not.toHaveBeenCalled();
		expect(card()?.textContent).not.toContain("Both exist.");
		await act(async () => pick(VAGUE));
		expect(card()?.textContent).toContain("Both exist.");
		expect(ask).toHaveBeenCalledOnce();
	});

	it("reads the place again when the writer comes back to a word", async () => {
		const OTHER = issue("stuff", { ...VAGUE, id: "stuff", text: "stuff" });
		await open("ready");
		await settle();
		await act(async () => publish([VAGUE, OTHER]));
		await act(async () => pick(OTHER));
		await settle();
		await act(async () => pick(VAGUE));
		expect(card()?.textContent).not.toContain("Both exist.");
		await settle();
		expect(ask).toHaveBeenCalledTimes(3);
		expect(card()?.textContent).toContain("Both exist.");
	});

	it("shows known rewrites at once, without asking again", async () => {
		await open("ready");
		await act(async () => closeIssue());
		recall.mockReturnValue(rewrites);
		await act(async () => pick(VAGUE));
		expect(card()?.textContent).toContain("Both exist.");
		await settle();
		expect(ask).not.toHaveBeenCalled();
	});

	it("asks again for a sentence that had no better wording", async () => {
		await open("ready");
		await act(async () => closeIssue());
		recall.mockReturnValue({ ...rewrites, texts: [] });
		await act(async () => pick(VAGUE));
		await settle();
		expect(ask).toHaveBeenCalledOnce();
	});

	it("takes the rewrites away when a new check reads a changed draft", async () => {
		await open("ready");
		await settle();
		isCurrent.mockReturnValue(false);
		await act(async () => publish([{ ...VAGUE }, FIRST]));
		await settle();
		expect(ask).toHaveBeenCalledOnce();
		expect(card()?.textContent).not.toContain("Both exist.");
		expect(card()?.textContent).toContain("Suggest a rewrite");
	});

	it("takes the rewrites away when the draft changes, and offers the button", async () => {
		await open("ready");
		await settle();
		await change("another");
		expect(card()?.textContent).toContain("Both exist.");
		await change("doc");
		await settle();
		expect(ask).toHaveBeenCalledOnce();
		expect(card()?.textContent).not.toContain("Both exist.");
		expect(card()?.textContent).toContain("Suggest a rewrite");
	});

	it("offers the button after a failure, and does not ask by itself", async () => {
		await open("ready");
		ask.mockResolvedValueOnce(null);
		await settle();
		await settle();
		expect(ask).toHaveBeenCalledOnce();
		await inCard("Suggest a rewrite");
		await settle();
		expect(card()?.textContent).toContain("Desire exists.");
	});

	it("says that Assist is off, and asks as soon as it is on", async () => {
		await open("off");
		await settle();
		await inCard("Suggest a rewrite");
		await settle();
		expect(ask).not.toHaveBeenCalled();
		await inCard("Turn on Assist");
		expect(turnOn).toHaveBeenCalledOnce();
		await act(async () =>
			root.render(
				panel(
					{},
					{ availability: "ready", turnOn, ask, recall, isCurrent, apply },
				),
			),
		);
		await settle();
		expect(card()?.textContent).toContain("Desire exists.");
	});

	it("is not offered for a spelling mistake or on someone else's draft", async () => {
		await open("not-owned");
		expect(card()?.textContent).not.toContain("Suggest a rewrite");
		await open("ready");
		await act(async () => pick(FIRST));
		await settle();
		expect(card()?.textContent).not.toContain("Suggest a rewrite");
		expect(ask).not.toHaveBeenCalled();
	});

	it("starts from the panel too", async () => {
		await open("ready");
		await act(async () => pick(FIRST));
		await act(async () => {
			[...document.querySelectorAll<HTMLElement>("[data-check-panel] button")]
				.find(({ textContent }) => textContent === "Suggest a rewrite")
				?.click();
		});
		await settle();
		expect(card()?.textContent).toContain("Desire exists.");
	});
});

describe("working through the issues", () => {
	const fixInCard = () =>
		act(async () => {
			card()?.querySelector<HTMLButtonElement>(".bg-primary")?.click();
		});
	const step = (name: string) =>
		act(async () => {
			card()
				?.querySelector<HTMLButtonElement>(`[aria-label="${name} issue"]`)
				?.click();
		});

	it("starts at the first one, and steps both ways", async () => {
		await press("Fix them one by one");
		expect(card()?.textContent).toContain("1 of 2");
		await step("Next");
		expect(card()?.textContent).toContain("2 of 2");
		expect(card()?.textContent).toContain("Use have.");
		await step("Previous");
		expect(card()?.textContent).toContain("1 of 2");
	});

	it("says when nothing is left", async () => {
		const said: string[] = [];
		const listen = (event: Event) =>
			said.push((event as CustomEvent<ToastDetail>).detail.message);
		window.addEventListener("recto:toast", listen);
		await press("Fix them one by one");
		await fixInCard();
		expect(card()?.textContent).toContain("Use have.");
		await fixInCard();
		window.removeEventListener("recto:toast", listen);
		expect(card()).toBeNull();
		expect(said).toEqual(["Nothing left to fix."]);
	});
});

describe("the writing check panel", () => {
	it("says so when the check failed, not that nothing is wrong", async () => {
		await act(async () => publish([], null));
		expect(document.body.textContent).toContain("The writing check failed.");
		expect(document.body.textContent).not.toContain("Nothing to fix.");
	});

	it("puts mistakes before style, under a heading each", async () => {
		await act(async () => publish([ADVERB, FIRST, SECOND]));
		expect(
			[...document.querySelectorAll("h2")].map((title) => title.textContent),
		).toEqual(["Spelling1", "Grammar1", "Adverbs1"]);
		expect(document.querySelector("[role=status]")?.textContent).toBe(
			"2 mistakes, 1 style note",
		);
	});

	it("shows a repeated mistake once and corrects every copy", async () => {
		const again = issue("Teh", {
			id: "again",
			from: 9,
			to: 12,
			fixes: [{ from: 9, to: 12, text: "The" }],
		});
		await act(async () => publish([FIRST, again, SECOND]));
		expect(document.body.textContent).toContain("2 times");
		await press("Change all 2 to “the”");
		expect(vi.mocked(surface.replace).mock.calls).toEqual([
			[again, again.fixes[0]],
			[FIRST, FIRST.fixes[0]],
		]);
		expect(document.body.textContent).not.toContain("Spelling1");
	});

	it("never offers to change every copy of a style note at once", async () => {
		const again = { ...ADVERB, id: "again", from: 30, to: 36 };
		await act(async () => publish([ADVERB, again]));
		expect(button("Show them")).toBeDefined();
		expect(button("Fix all 2")).toBeUndefined();
		await press("Show them");
		expect(document.querySelector("[aria-current]")?.textContent).toContain(
			"1 of 2",
		);
	});

	it("takes back a dismissal", async () => {
		const offers: (() => void)[] = [];
		const listen = (event: Event) => {
			const { action } = (event as CustomEvent<ToastDetail>).detail;
			if (action) offers.push(action.run);
		};
		window.addEventListener("recto:toast", listen);
		await press("Dismiss");
		window.removeEventListener("recto:toast", listen);
		const saved = () =>
			window.localStorage.getItem("recto:dismissed-checks:writer:document");
		expect(saved()).toContain(FIRST.key);
		offers[0]?.();
		expect(saved()).toBeNull();
	});

	it("moves the focus to the next issue when one goes", async () => {
		await press("Dismiss");
		expect(document.activeElement?.textContent).not.toBe("");
		expect(document.activeElement?.tagName).not.toBe("BODY");
	});

	it("turns both checks on from the empty state", async () => {
		await act(async () => root.render(panel({ spellcheck: false })));
		await press("Check this draft");
		expect(toggleSpellcheck).toHaveBeenCalledOnce();
		expect(toggleLint).toHaveBeenCalledOnce();
	});

	it("lets the writer set both piece language and default language", async () => {
		const setEnglishVariety = vi.fn();
		const onPieceLanguageChange = vi.fn();
		await act(async () =>
			root.render(
				<StudioSettingsProvider
					value={
						{
							...DEFAULTS,
							spellcheck: false,
							englishVariety: "american",
							setEnglishVariety,
							addToDictionary,
							setCheckOff,
							toggleSpellcheck,
							toggleLint,
						} as unknown as StudioSettingsApi
					}
				>
					<CheckPanel
						canRewrite
						isPreview={false}
						pieceLanguage="en-GB"
						onPieceLanguageChange={onPieceLanguageChange}
						onGoTo={(go) => go()}
					/>
				</StudioSettingsProvider>,
			),
		);
		const selects = [...document.querySelectorAll("select")];
		expect(selects.length).toBeGreaterThanOrEqual(2);
		const [pieceSelect, defaultSelect] = selects;
		expect(pieceSelect?.value).toBe("en-GB");
		expect(defaultSelect?.value).toBe("american");
		const setSelect = (el: HTMLSelectElement, value: string) => {
			Object.getOwnPropertyDescriptor(
				HTMLSelectElement.prototype,
				"value",
			)?.set?.call(el, value);
			el.dispatchEvent(new Event("change", { bubbles: true }));
		};
		await act(async () => {
			if (pieceSelect) setSelect(pieceSelect, "en-US");
			if (defaultSelect) setSelect(defaultSelect, "british");
		});
		expect(onPieceLanguageChange).toHaveBeenCalledWith("en-US");
		expect(setEnglishVariety).toHaveBeenCalledWith("british");
	});
});
