import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LabReview } from "@/lib/writing/lab";
import { MetaphorMargin } from "./metaphor-margin";
import { type MetaphorLab, MetaphorWalk } from "./metaphor-walk";

function makeLab(overrides: Partial<MetaphorLab> = {}): MetaphorLab {
	return {
		walkMetaphors: vi.fn(),
		decideMetaphor: vi.fn(),
		previousMetaphor: vi.fn(),
		nextMetaphor: vi.fn(),
		selectMetaphor: vi.fn(),
		closeMetaphorStop: vi.fn(),
		revealMetaphor: vi.fn(),
		dismissReview: vi.fn(),
		...overrides,
	};
}

function rect(
	left: number,
	top: number,
	width: number,
	height: number,
): DOMRect {
	return {
		x: left,
		y: top,
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height,
		toJSON: () => ({}),
	};
}

function setupWidePane(marks: { group: number; top: number }[]) {
	const pane = document.createElement("div");
	pane.dataset.paneId = "pane-1";
	pane.getBoundingClientRect = () => rect(0, 0, 1440, 900);

	const scroller = document.createElement("div");
	scroller.className = "recto-rich-pane";
	const prose = document.createElement("div");
	prose.className = "ProseMirror";
	prose.getBoundingClientRect = () => rect(360, 0, 720, 1200);

	for (const item of marks) {
		const span = document.createElement("span");
		span.dataset.metaphorGroup = String(item.group);
		const box = rect(420, item.top, 120, 24);
		span.getBoundingClientRect = () => box;
		span.getClientRects = () => [box] as unknown as DOMRectList;
		prose.append(span);
	}

	scroller.append(prose);
	pane.append(scroller);
	document.body.append(pane);
	return pane;
}

describe("metaphor marginalia", () => {
	let root: ReturnType<typeof createRoot> | null = null;
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

	afterEach(async () => {
		await act(async () => root?.unmount());
		root = null;
		document.body.replaceChildren();
	});

	async function renderWalk(lab: MetaphorLab, review: LabReview) {
		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () =>
			root?.render(<MetaphorWalk lab={lab} review={review} />),
		);
		const button = (label: string) =>
			[...host.querySelectorAll("button")].find(
				(b) => b.textContent?.trim() === label,
			);
		return { host, button };
	}

	it("asks about a group of metaphors and keeps Assist's view hidden until requested", async () => {
		const text = "See what the toolkits buy you when you point them at it.";
		const at = (phrase: string) => ({
			from: text.indexOf(phrase),
			to: text.indexOf(phrase) + phrase.length,
			reason: "You aim a box of tools and receive goods.",
			group: 0,
			worn: true,
			feeling: "The sentence is neutral.",
			real: "No: aiming tools does not buy anything.",
			doubt: "Nobody buys by aiming tools.",
		});
		const review: LabReview = {
			pass: "metaphors",
			assessment: "",
			findings: [at("toolkits"), at("buy"), at("point")],
			opening: null,
			openings: [],
			dropped: 0,
			text,
			walk: { at: 0, decided: {} },
		};
		const props = makeLab();
		const { host, button } = await renderWalk(props, review);
		expect(host.textContent).toContain("1 of 1");
		expect(host.textContent).toContain("“toolkits” “buy” “point”");
		expect(host.textContent).toContain("Taken literally");
		expect(host.textContent).toContain(
			"You aim a box of tools and receive goods.",
		);
		expect(host.textContent).not.toContain("Nobody buys");
		expect(host.textContent).not.toContain("Feeling:");
		expect(host.textContent).not.toContain("Could it happen?");
		await act(async () => button("Show Assist’s view")?.click());
		expect(host.textContent).toContain("Feeling: The sentence is neutral.");
		expect(document.activeElement?.textContent).toContain("1 of 1");
		expect(host.textContent).toContain(
			"Could it happen? No: aiming tools does not buy anything.",
		);
		expect(host.textContent).toContain("Nobody buys by aiming tools.");
		await act(async () => button("Keep it")?.click());
		await act(async () => button("Flag to rework")?.click());
		expect(props.decideMetaphor).toHaveBeenNthCalledWith(1, "keep");
		expect(props.decideMetaphor).toHaveBeenNthCalledWith(2, "rework");
	});

	it("sums up the walk once every metaphor has an answer", async () => {
		const found = { reason: "", worn: false };
		const review: LabReview = {
			pass: "metaphors",
			assessment: "",
			findings: [
				{ ...found, from: 0, to: 3, group: 0 },
				{ ...found, from: 7, to: 15, group: 1 },
			],
			opening: null,
			openings: [],
			dropped: 0,
			text: "Sea of troubles",
			walk: { at: null, decided: { 0: "keep", 1: "rework" } },
		};
		const { host } = await renderWalk(makeLab(), review);
		expect(host.textContent).toContain("Metaphors · all 2 looked at");
		expect(host.textContent).toContain("1 kept · 1 flagged");
		expect(host.textContent).toContain("Your flags are in Notes.");
	});

	it("offers Assist's view even when it has no doubt", async () => {
		const review: LabReview = {
			pass: "metaphors",
			assessment: "",
			findings: [{ from: 0, to: 3, reason: "", group: 0, worn: false }],
			opening: null,
			openings: [],
			dropped: 0,
			text: "Sea of troubles",
			walk: { at: 0, decided: {} },
		};
		const { host, button } = await renderWalk(makeLab(), review);
		await act(async () => button("Show Assist’s view")?.click());
		expect(host.textContent).toContain("it sees no problem here");
	});

	it("warns to look closely when the literal picture could not happen", async () => {
		const review: LabReview = {
			pass: "metaphors",
			assessment: "",
			findings: [
				{
					from: 0,
					to: 3,
					reason: "",
					real: "No: nobody does this.",
					group: 0,
					worn: false,
				},
			],
			opening: null,
			openings: [],
			dropped: 0,
			text: "Sea of troubles",
			walk: { at: 0, decided: {} },
		};
		const { host, button } = await renderWalk(makeLab(), review);
		await act(async () => button("Show Assist’s view")?.click());
		expect(host.textContent).not.toContain("no problem");
		expect(host.textContent).toContain("Look closely.");
	});

	it("renders clickable sidenotes beside their lines in the right margin on wide viewports", async () => {
		const pane = setupWidePane([
			{ group: 0, top: 260 },
			{ group: 1, top: 480 },
		]);
		const review: LabReview = {
			pass: "metaphors",
			assessment: "",
			findings: [
				{
					from: 0,
					to: 16,
					reason: "Hands over one person for another.",
					group: 0,
					worn: false,
				},
				{
					from: 18,
					to: 34,
					reason: "Walks up to a precious object.",
					group: 1,
					worn: false,
				},
			],
			opening: null,
			openings: [],
			dropped: 0,
			text: "make an exchange. arrived at value.",
			walk: { at: null, decided: {} },
		};
		const props = makeLab();
		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () =>
			root?.render(
				<MetaphorMargin
					lab={props}
					review={review}
					activePaneId="pane-1"
					activeDocId="doc-1"
					activeMode="rich"
				/>,
			),
		);

		const aside = pane.querySelector('aside[aria-label="Metaphors"]');
		expect(aside).not.toBeNull();
		expect(aside?.textContent).toContain("Metaphors · 2 to look at");
		expect(aside?.textContent).toContain("Hands over one person for another.");
		expect(aside?.textContent).toContain("Walks up to a precious object.");

		const secondSidenote = [...(aside?.querySelectorAll("button") ?? [])].find(
			(b) => b.textContent?.includes("arrived at value"),
		);
		expect(secondSidenote).toBeDefined();
		await act(async () => secondSidenote?.click());
		expect(props.selectMetaphor).toHaveBeenCalledWith(1);
	});

	it("opens the active metaphor card in the right margin with a connector", async () => {
		const pane = setupWidePane([
			{ group: 0, top: 260 },
			{ group: 1, top: 480 },
		]);
		const review: LabReview = {
			pass: "metaphors",
			assessment: "",
			findings: [
				{
					from: 0,
					to: 16,
					reason: "Hands over one person for another.",
					group: 0,
					worn: false,
				},
				{
					from: 18,
					to: 34,
					reason: "Walks up to a precious object.",
					group: 1,
					worn: false,
				},
			],
			opening: null,
			openings: [],
			dropped: 0,
			text: "make an exchange. arrived at value.",
			walk: { at: 0, decided: {} },
		};
		const props = makeLab();
		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () =>
			root?.render(
				<MetaphorMargin
					lab={props}
					review={review}
					activePaneId="pane-1"
					activeDocId="doc-1"
					activeMode="rich"
				/>,
			),
		);

		const aside = pane.querySelector('aside[aria-label="Metaphors"]');
		expect(aside?.textContent).toContain("1 of 2");
		expect(aside?.textContent).toContain("Does this picture do the job here?");
		expect(aside?.querySelectorAll("svg path").length).toBeGreaterThanOrEqual(
			2,
		);
	});

	it("falls back to a floating card when the right gutter is too narrow", async () => {
		const pane = document.createElement("div");
		pane.dataset.paneId = "pane-narrow";
		pane.getBoundingClientRect = () => rect(0, 0, 760, 800);
		const scroller = document.createElement("div");
		scroller.className = "recto-rich-pane";
		const prose = document.createElement("div");
		prose.className = "ProseMirror";
		prose.getBoundingClientRect = () => rect(20, 0, 720, 800);
		scroller.append(prose);
		pane.append(scroller);
		document.body.append(pane);

		const review: LabReview = {
			pass: "metaphors",
			assessment: "",
			findings: [
				{
					from: 0,
					to: 16,
					reason: "Hands over one person for another.",
					group: 0,
					worn: false,
				},
			],
			opening: null,
			openings: [],
			dropped: 0,
			text: "make an exchange.",
			walk: { at: 0, decided: {} },
		};
		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () =>
			root?.render(
				<MetaphorMargin
					lab={makeLab()}
					review={review}
					activePaneId="pane-narrow"
					activeDocId="doc-1"
					activeMode="rich"
				/>,
			),
		);

		const aside = pane.querySelector('aside[aria-label="Metaphors"]');
		expect(aside).not.toBeNull();
		expect(aside?.textContent).toContain("1 of 1");
		expect(aside?.textContent).toContain("Hands over one person for another.");
	});
});
