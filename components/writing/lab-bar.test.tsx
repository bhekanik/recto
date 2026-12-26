import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	type LabProposal,
	type LabReview,
	proposalFor,
	toggleCut,
} from "@/lib/writing/lab";
import type { LabController } from "@/lib/writing/use-lab";
import { LabBar } from "./lab-bar";

const base = "So, basically, the plan works. It really does work well.";
const cut = (text: string, reason: string) => ({
	from: base.indexOf(text),
	to: base.indexOf(text) + text.length,
	reason,
});

function made(): LabProposal {
	const proposal = proposalFor(
		20,
		base,
		[cut("So, basically, ", "throat-clearing"), cut(" really", "")],
		2,
	);
	if (!proposal) throw new Error("no proposal");
	return proposal;
}

type BarLab = Parameters<typeof LabBar>[0]["lab"];

function lab(overrides: Partial<BarLab> = {}): BarLab {
	return {
		busy: null,
		proposal: null,
		review: null,
		makeCuts: vi.fn(async () => {}),
		walk: vi.fn(),
		decide: vi.fn(),
		dismissProposal: vi.fn(),
		dismissReview: vi.fn(),
		walkMetaphors: vi.fn(),
		previousMetaphor: vi.fn(),
		decideMetaphor: vi.fn(),
		...overrides,
	} satisfies Partial<LabController>;
}

describe("the Lab bar", () => {
	let root: ReturnType<typeof createRoot> | null = null;
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

	afterEach(async () => {
		await act(async () => root?.unmount());
		root = null;
		document.body.replaceChildren();
	});

	async function render(props: BarLab) {
		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => root?.render(<LabBar lab={props} />));
		const button = (label: string) =>
			[...host.querySelectorAll("button")].find((b) => b.textContent === label);
		return { host, button };
	}

	it("is absent while the Lab has nothing to show", async () => {
		const { host } = await render(lab());
		expect(host.textContent).toBe("");
	});

	it("says which pass is reading the draft", async () => {
		const trimming = await render(lab({ busy: { kind: "trim", target: 30 } }));
		expect(trimming.host.textContent).toContain(
			"Shorten by a third · Reading the draft…",
		);
	});

	it("sums up the proposal and offers the three choices", async () => {
		const props = lab({ proposal: made() });
		const { host, button } = await render(props);
		expect(host.textContent).toContain(
			"Shorten by a fifth · 10 → 7 words · −30%",
		);
		expect(host.textContent).toContain(
			"Crossed-out words would go. Select one to keep it. 2 suggestions could not be placed exactly and were left out.",
		);
		await act(async () => button("Make the cuts")?.click());
		await act(async () => button("Walk through")?.click());
		await act(async () => button("Done")?.click());
		expect(props.makeCuts).toHaveBeenCalledTimes(1);
		expect(props.walk).toHaveBeenCalledTimes(1);
		expect(props.dismissProposal).toHaveBeenCalledTimes(1);
	});

	it("holds Make the cuts once every cut is kept", async () => {
		const all = toggleCut(toggleCut(made(), 0), 1);
		const { button } = await render(lab({ proposal: all }));
		expect(button("Make the cuts")?.disabled).toBe(true);
	});

	it("asks about a group of metaphors and keeps the Lab's view back until asked", async () => {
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
		const props = lab({ review });
		const { host, button } = await render(props);
		expect(host.textContent).toContain("1 of 1 · “toolkits” “buy” “point”");
		expect(host.textContent).toContain(
			"Taken literally: You aim a box of tools and receive goods.",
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
		const { host } = await render(lab({ review }));
		expect(host.textContent).toContain(
			"Metaphors · all 2 looked at · 1 kept · 1 flagged",
		);
		expect(host.textContent).toContain("Your flags are in Notes.");
		expect(host.querySelector("section")?.getAttribute("aria-label")).toBe(
			"Metaphors",
		);
	});

	it("offers the Lab's view even when it has no doubt, so the button gives nothing away", async () => {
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
		const { host, button } = await render(lab({ review }));
		await act(async () => button("Show Assist’s view")?.click());
		expect(host.textContent).toContain("it sees no problem here");
	});

	it("does not call a picture fine when it could not happen", async () => {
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
		const { host, button } = await render(lab({ review }));
		await act(async () => button("Show Assist’s view")?.click());
		expect(host.textContent).not.toContain("no problem");
		expect(host.textContent).toContain("Look closely.");
	});

	it("walks through one cut at a time with its reason", async () => {
		const props = lab({ proposal: { ...made(), walking: 1, kept: [1] } });
		const { host, button } = await render(props);
		expect(host.textContent).toContain("Cut 2 of 2 · kept");
		expect(host.textContent).toContain("No reason given.");
		await act(async () => button("Keep the words")?.click());
		await act(async () => button("Cut them")?.click());
		expect(props.decide).toHaveBeenNthCalledWith(1, true);
		expect(props.decide).toHaveBeenNthCalledWith(2, false);
	});
});
