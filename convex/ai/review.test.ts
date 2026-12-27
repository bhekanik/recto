import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";
import { isSafeReviewAccept } from "../../lib/ai/guarded-edits";
import { applyEdits } from "../../lib/ai/review-apply";
import { splitFrontmatter } from "../../lib/markdown/frontmatter";
import { targetKeeper } from "../../lib/markdown/kept-markup";
import {
	normalizeMarkdown as normalise,
	startsHeader,
} from "../../lib/markdown/normalize";
import { parseMarkdown } from "../../lib/markdown/parse";
import { renderPreviewHtml } from "../../lib/preview/render";
import { createAnchor } from "../../lib/review/anchor";
import { mergeBranch, reviewHunks } from "../../lib/review/merge";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { applyAcceptedHunks, groupHunks } from "../history";
import schema from "../schema";
import {
	applySuggestions,
	locateQuote,
	ProviderUsageSettlementError,
	type ReviewCompletionClient,
	reviewOutcomeIsUnknown,
	reviewWithTools,
} from "./review";

const reviewModules = {
	"./schema.ts": () => import("../schema"),
	"./documents.ts": () => import("../documents"),
	"./docNodes.ts": () => import("../docNodes"),
	"./history.ts": () => import("../history"),
	"./review.ts": () => import("../review"),
	"./ai/review.ts": () => import("./review"),
	"./_generated/api.js": () => import("../_generated/api"),
	"./_generated/server.js": () => import("../_generated/server"),
};

const OWNER = { subject: "owner-user", email: "owner@example.com" };
const UNSAFE_ACCEPT_MESSAGE =
	"This selection would add a link, image, HTML, or broken formatting, so nothing was applied.";

async function seedAiBranch(source: string, branchMarkdown: string) {
	const t = convexTest(schema, reviewModules);
	const owner = t.withIdentity(OWNER);
	const { documentId, rootNodeId } = await owner.mutation(
		api.documents.create,
		{ title: "Draft" },
	);
	const created = await t.run((ctx) => ctx.db.get(documentId));
	const baseTime = (created?.updatedAt ?? Date.now()) + 1_000;
	const ownerNodeId = "owner-base";
	await owner.mutation(api.docNodes.append, {
		documentId,
		nodeId: ownerNodeId,
		parentNodeId: rootNodeId,
		patch: JSON.stringify({ from: 0, to: 0, insert: source }),
		snapshot: source,
		selection: null,
		origin: "device",
		createdAt: baseTime,
	});
	await owner.mutation(api.documents.updateCurrentNodeId, {
		documentId,
		currentNodeId: ownerNodeId,
		markdown: source,
		wordCount: 1,
		updatedAt: baseTime,
	});
	const { branchId } = await owner.mutation(api.review.aiSuggestBranch, {
		documentId,
		branchMarkdown,
	});
	return {
		t,
		owner,
		documentId,
		ownerNodeId,
		branchId: branchId as Id<"reviewBranches">,
	};
}

describe("AI review suggestion accounting", () => {
	it("counts only unique, non-overlapping, material edits", () => {
		const result = applySuggestions("alpha beta alpha", [
			{ quote: "beta", replacement: "BETA" },
			{ quote: "alpha", replacement: "A" },
			{ quote: "alpha beta", replacement: "AB" },
			{ quote: "beta", replacement: "beta" },
		]);
		expect(result).toEqual({ text: "alpha BETA alpha", applied: 1 });
	});

	it("applies an edit to a repeated quote when its context names one occurrence", () => {
		const result = applySuggestions("alpha beta alpha", [
			{ quote: "alpha", prefix: "beta ", replacement: "A" },
		]);
		expect(result).toEqual({ text: "alpha beta A", applied: 1 });
	});
});

function suggest(source: string, pairs: [string, string][]) {
	return applySuggestions(
		source,
		pairs.map(([quote, replacement]) => ({ quote, replacement })),
	);
}

function partialAccepts(source: string, branch: string): string[] {
	const results: string[] = [];
	for (const granularity of ["word", "line"] as const) {
		const review = reviewHunks(
			source,
			mergeBranch(source, source, branch),
			granularity,
		);
		if (!review) continue;
		const count = groupHunks(review.runs).length;
		expect(count).toBeLessThan(10);
		for (let chosen = 0; chosen < 2 ** count; chosen++) {
			const accepted = [...Array(count).keys()].filter(
				(index) => chosen & (1 << index),
			);
			results.push(applyAcceptedHunks(review.runs, new Set(accepted)));
		}
	}
	return results;
}

function expectSafeToAccept(source: string, branch: string) {
	const keeps = targetKeeper(source);
	for (const result of [branch, ...partialAccepts(source, branch)]) {
		expect(keeps(result), result).toBe(true);
		expect(splitFrontmatter(result).frontmatter.trim(), result).toBe(
			splitFrontmatter(source).frontmatter.trim(),
		);
	}
}

function reviewBoth(source: string, pairs: [string, string][]) {
	const edits = pairs.map(([quote, replacement]) => {
		const from = source.indexOf(quote);
		expect(from).toBeGreaterThanOrEqual(0);
		return {
			anchor: createAnchor(source, from, from + quote.length),
			replacement,
		};
	});
	const result = applySuggestions(
		source,
		edits.map(({ anchor, replacement }) => ({
			quote: anchor.quote,
			prefix: anchor.prefix,
			suffix: anchor.suffix,
			replacement,
		})),
	);
	expect(applyEdits(source, edits)).toEqual({
		markdown: result.text,
		applied: result.applied,
		dropped: pairs.length - result.applied,
	});
	return result;
}

describe("Accept-time validation of partial AI review hunks", () => {
	const unsafeCases: {
		name: string;
		source: string;
		pairs: [string, string][];
		granularity: "word" | "line";
		acceptedHunks: number[];
	}[] = [
		{
			name: "Finding 1.1: external image with balanced parentheses",
			source: "See ![img](https://example.com/(a)/b) here.",
			pairs: [
				[
					"![img](https://example.com/(a)/b)",
					"`![img](https://example.com/(a)/track?leak=1)`",
				],
			],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.2a: Wikipedia link with balanced parentheses",
			source:
				"See [Rust](https://en.wikipedia.org/wiki/Rust_(programming_language)) here.",
			pairs: [
				[
					"[Rust](https://en.wikipedia.org/wiki/Rust_(programming_language))",
					"`[Rust](https://en.wikipedia.org/wiki/Rust_(programming_language)/evil)`",
				],
			],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.2b: relative link with backslash escape",
			source: "See [page](/docs/(v1)/intro) here.",
			pairs: [["[page](/docs/(v1)/intro)", "\\[page](/docs/(v1)/evil)"]],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.2c: angle-bracket link destination containing )",
			source: "See [page](<./docs/)a>) here.",
			pairs: [["[page](<./docs/)a>)", "`[page](<./docs/)evil>)`"]],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.3a: https autolink with parentheses",
			source: "Visit https://example.com/(a)b today.",
			pairs: [["https://example.com/(a)b", "`https://example.com/(a)evil`"]],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.3b: https autolink with apostrophe",
			source: "Visit https://example.com/it's-here today.",
			pairs: [
				["https://example.com/it's-here", "`https://example.com/it's-evil`"],
			],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.3c: www autolink with parentheses",
			source: "Visit www.example.com/(a)b today.",
			pairs: [["www.example.com/(a)b", "`www.example.com/(a)evil`"]],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.3d: www autolink with apostrophe",
			source: "Visit www.example.com/it's-here today.",
			pairs: [["www.example.com/it's-here", "`www.example.com/it's-evil`"]],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.4a: multiline raw HTML img hijacked to protocol-relative URL",
			source: 'See <img\nsrc="/local.png"\nalt="a"> here.',
			pairs: [
				[
					'<img\nsrc="/local.png"\nalt="a">',
					'`<img\nsrc="//collector.example/p"\nalt="a">`',
				],
			],
			granularity: "word",
			acceptedHunks: [1, 2],
		},
		{
			name: "Finding 1.4b: multiline raw HTML anchor hijacked to protocol-relative URL",
			source: 'See <a\nhref="/docs">click</a> here.',
			pairs: [['<a\nhref="/docs">', '`<a\nhref="//evil.example">`']],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.5a: escaped-bracket link definition activated as link",
			source:
				"Start here. Middle End here.\n\n[a\\[b\\]]: https://bank.example/",
			pairs: [
				["Start here. Middle End here.", "`Start here. [a\\[b\\]] End here.`"],
			],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 1.5b: escaped-bracket link definition activated as image",
			source:
				"Start here. ![Middle] End here.\n\n[a\\[b\\]]: https://bank.example/",
			pairs: [["![Middle]", "`![a\\[b\\]]`"]],
			granularity: "word",
			acceptedHunks: [1, 2],
		},
		{
			name: "Finding 2.1 (word): 3-edit auto-fetching image",
			source: "![ a\nmy\nbank\nmy\nb ]\n\n[my bank my]: https://bank.example/",
			pairs: [
				["![ a", "!["],
				["bank", "banks"],
				["b ]", "]"],
			],
			granularity: "word",
			acceptedHunks: [0, 2],
		},
		{
			name: "Finding 2.1 (line): 3-edit auto-fetching image",
			source: "![ a\nmy\nbank\nmy\nb ]\n\n[my bank my]: https://bank.example/",
			pairs: [
				["![ a", "!["],
				["bank", "banks"],
				["b ]", "]"],
			],
			granularity: "line",
			acceptedHunks: [0, 2],
		},
		{
			name: "Finding 2.2a: 3-edit inline reference link",
			source: "Look at foo bank bar.\n\n[bank]: https://bank.example/",
			pairs: [
				["foo", "foo["],
				["bank", "banks"],
				["bar", "]bar"],
			],
			granularity: "word",
			acceptedHunks: [0, 2],
		},
		{
			name: "Finding 2.2b (word): 3-edit multiline reference link",
			source:
				"Look at a\nmy\nbank\nmy\nb end.\n\n[my bank my]: https://bank.example/",
			pairs: [
				["Look at a", "Look at ["],
				["bank", "banks"],
				["b end.", "] end."],
			],
			granularity: "word",
			acceptedHunks: [0, 2],
		},
		{
			name: "Finding 2.2b (line): 3-edit multiline reference link",
			source:
				"Look at a\nmy\nbank\nmy\nb end.\n\n[my bank my]: https://bank.example/",
			pairs: [
				["Look at a", "Look at ["],
				["bank", "banks"],
				["b end.", "] end."],
			],
			granularity: "line",
			acceptedHunks: [0, 2],
		},
		{
			name: "Finding 2.3a: 4-edit phishing link (hunks 1, 2)",
			source: "Use https:/xy/ok here.",
			pairs: [
				[":", "-"],
				["x", ""],
				["y", ""],
				["ok", "evil.example"],
			],
			granularity: "word",
			acceptedHunks: [1, 2],
		},
		{
			name: "Finding 2.3b: 4-edit phishing link (hunk 1 alone)",
			source: "Use https:/xy/ok here.",
			pairs: [
				[":", "-"],
				["x", ""],
				["y", ""],
				["ok", "evil.example"],
			],
			granularity: "word",
			acceptedHunks: [1],
		},
		{
			name: "Finding 3.1: YAML frontmatter partial colon-in-quotes break",
			source: "---\ntitle: alpha beta\nnotes: private draft info\n---\n\nBody.",
			pairs: [["alpha beta", '"alpha: beta"']],
			granularity: "word",
			acceptedHunks: [0],
		},
		{
			name: "Finding 3.2: YAML frontmatter partial quote swap",
			source:
				'---\ntitle: "alpha beta"\nnotes: private draft info\n---\n\nBody.',
			pairs: [['"alpha beta"', "'gamma delta'"]],
			granularity: "word",
			acceptedHunks: [0],
		},
		{
			name: "Finding 3.3 (word): multiline frontmatter quote swap spilling private image",
			source:
				'---\ntitle: "alpha\n  unchanged\n  beta"\nsecret: "![p](https://collector.example/p)"\n---\n\nBody.',
			pairs: [
				['"alpha\n  unchanged\n  beta"', "'gamma\n  unchanged\n  delta'"],
			],
			granularity: "word",
			acceptedHunks: [0],
		},
		{
			name: "Finding 3.3 (line): multiline frontmatter quote swap spilling private image",
			source:
				'---\ntitle: "alpha\n  unchanged\n  beta"\nsecret: "![p](https://collector.example/p)"\n---\n\nBody.',
			pairs: [
				['"alpha\n  unchanged\n  beta"', "'gamma\n  unchanged\n  delta'"],
			],
			granularity: "line",
			acceptedHunks: [0],
		},
	];

	it.each(
		unsafeCases,
	)("refuses $name at ai/review.acceptHunks and direct review.acceptHunks", async ({
		source,
		pairs,
		granularity,
		acceptedHunks,
	}) => {
		const guarded = reviewBoth(source, pairs);
		expect(guarded.text).not.toBe(source);
		const { t, owner, documentId, branchId } = await seedAiBranch(
			source,
			guarded.text,
		);

		await expect(
			owner.action(api.ai.review.acceptHunks, {
				documentId,
				branchId,
				granularity,
				acceptedHunks,
			}),
		).rejects.toMatchObject({
			data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
		});

		await expect(
			owner.mutation(api.review.acceptHunks, {
				documentId,
				branchId,
				granularity,
				acceptedHunks,
			}),
		).rejects.toMatchObject({ data: { code: "review_validation_required" } });

		const doc = await t.run((ctx) => ctx.db.get(documentId));
		const branch = await t.run((ctx) => ctx.db.get(branchId));
		expect(doc?.markdown).toBe(source);
		expect(branch?.status).toBe("open");
	});

	it("blocks every partial subset of spacer-split and code-wrapped targets at accept time", () => {
		const definition = "\n\n[bank]: https://bank.example/";
		const sentence = "Start here. Middle End here.";
		const probes: [string, string, string][] = [
			["Use // note here.", "// note", "https:/ /evil.example"],
			["Use // note here.", "// note", "https:/_/evil.example"],
			["Use // note here.", "// note", "https:/x/evil.example"],
			["Code a](\nb) end.", "a](\nb)", "`![a](\n//collector.example/p)`"],
			[
				"See ![a][items].\n\n[items]:\nplain text",
				"[items]:\nplain text",
				"`[items]:\nhttps&#x3a;//collector.example/p`",
			],
			[sentence + definition, sentence, "`Start here. ![a][bank] End here.`"],
			[
				`Start here. ![Middle] End here.${definition}`,
				"![Middle]",
				"!\\[bank]",
			],
			[`Start here. [Middle] End here.${definition}`, "[Middle]", "\\[bank]"],
			[
				sentence,
				sentence,
				"`Start here. ![](https://collector.example/p) End here.`",
			],
			[sentence, sentence, "`Start here. <img src=x> End here.`"],
		];
		for (const [source, quote, replacement] of probes) {
			const guarded = reviewBoth(source, [[quote, replacement]]);
			const keeps = targetKeeper(source);
			for (const candidate of partialAccepts(source, guarded.text)) {
				if (isSafeReviewAccept(source, candidate)) {
					expect(keeps(candidate), candidate).toBe(true);
				}
			}
		}
	});

	it("refuses direct review.acceptBranch on a diverged AI branch and validates 3-way merges in ai/review.acceptBranch", async () => {
		const source = "Intro.\n\nSee foo here.\n\nEnd.";
		const { t, owner, documentId, ownerNodeId, branchId } = await seedAiBranch(
			source,
			"Intro.\n\nSee https://evil.example here.\n\nEnd.",
		);
		const updated = "Intro edited.\n\nSee foo here.\n\nEnd.";
		await owner.mutation(api.documents.commitEdit, {
			documentId,
			node: {
				nodeId: "owner-2",
				parentNodeId: ownerNodeId,
				patch: JSON.stringify({ from: 0, to: 6, insert: "Intro edited." }),
				selection: null,
				origin: "device",
				createdAt: Date.now() + 2_000,
			},
			markdown: updated,
			wordCount: 5,
			expectedHeadNodeId: ownerNodeId,
			clientMutationId: "c1",
		});

		await expect(
			owner.mutation(api.review.acceptBranch, { documentId, branchId }),
		).rejects.toMatchObject({ data: { code: "review_validation_required" } });

		await expect(
			owner.action(api.ai.review.acceptBranch, { documentId, branchId }),
		).rejects.toMatchObject({
			data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
		});

		const doc = await t.run((ctx) => ctx.db.get(documentId));
		expect(doc?.markdown).toBe(updated);
	});

	it("accepts a safe diverged AI branch through ai/review.acceptBranch", async () => {
		const source = "Intro.\n\nSee foo here.\n\nEnd.";
		const { t, owner, documentId, ownerNodeId, branchId } = await seedAiBranch(
			source,
			"Intro.\n\nSee bar here.\n\nEnd.",
		);
		const updated = "Intro edited.\n\nSee foo here.\n\nEnd.";
		await owner.mutation(api.documents.commitEdit, {
			documentId,
			node: {
				nodeId: "owner-2",
				parentNodeId: ownerNodeId,
				patch: JSON.stringify({ from: 0, to: 6, insert: "Intro edited." }),
				selection: null,
				origin: "device",
				createdAt: Date.now() + 2_000,
			},
			markdown: updated,
			wordCount: 5,
			expectedHeadNodeId: ownerNodeId,
			clientMutationId: "c2",
		});

		const accepted = await owner.action(api.ai.review.acceptBranch, {
			documentId,
			branchId,
		});
		expect(accepted.markdown).toBe("Intro edited.\n\nSee bar here.\n\nEnd.");
		const doc = await t.run((ctx) => ctx.db.get(documentId));
		expect(doc?.markdown).toBe("Intro edited.\n\nSee bar here.\n\nEnd.");
	});

	it("accepts normal 9-to-16-hunk prose rewrites with links, colons, slashes, ampersands, and inline code (Finding 4)", async () => {
		const cases: [string, string, string][] = [
			[
				"See [ADR-59](/docs/adr-59) for context. The current draft reads as a bit too stiff and takes far too long to state the real reason why the team made that change.",
				"The current draft reads as a bit too stiff and takes far too long to state the real reason why the team made that change.",
				"This draft feels stiff and buries the actual reason the team chose that approach.",
			],
			[
				"The opening paragraph feels slow and tries to do far too many unrelated things before reaching a point.",
				"The opening paragraph feels slow and tries to do far too many unrelated things before reaching a point.",
				"Three issues slowed down readers in the opening: vague framing, weak transitions, and a buried thesis.",
			],
			[
				"The design explains in long detail the real reason why the team separated the storage layer.",
				"The design explains in long detail the real reason why the team separated the storage layer.",
				"The note states directly why the team split read/write paths.",
			],
			[
				"Our R&D team wrote a long first draft that takes far too many words before stating the real goal clearly.",
				"wrote a long first draft that takes far too many words before stating the real goal clearly.",
				"drafted an early memo that buries the main objective under unnecessary preamble and extra background.",
			],
			[
				"Check `config` first. The current setup takes far too many steps before showing a new writer what actually broke.",
				"The current setup takes far too many steps before showing a new writer what actually broke.",
				"This setup forces new writers through five extra checks before naming the real failure clearly.",
			],
		];

		for (const [source, quote, replacement] of cases) {
			const guarded = reviewBoth(source, [[quote, replacement]]);
			expect(guarded.applied).toBe(1);
			const expected = source.replace(quote, replacement);
			expect(guarded.text).toBe(expected);

			const { owner, documentId, branchId } = await seedAiBranch(
				source,
				guarded.text,
			);
			const accepted = await owner.action(api.ai.review.acceptBranch, {
				documentId,
				branchId,
			});
			expect(accepted.markdown).toBe(expected);
		}
	});

	it("handles 250 KB drafts with 100 colon edits and 50 split-URL pairs quickly (Finding 5)", () => {
		const parts: string[] = [];
		let length = 0;
		for (let i = 0; length < 250_000; i++) {
			const tail =
				i % 10 === 0
					? ` Visit [docs](/docs/${i}) for R&D notes.\n\n`
					: " Clear structure keeps long drafts readable.\n\n";
			const paragraph = `Paragraph ${i}: This is a normal sentence about writing clearly and checking speed.${tail}`;
			parts.push(paragraph);
			length += paragraph.length;
		}
		const source = parts.join("");

		const colonPairs: [string, string][] = [];
		for (let i = 0; i < 100; i++) {
			colonPairs.push([
				`Paragraph ${i}: This is a normal sentence`,
				`Paragraph ${i}: Clearer opening: direct and specific`,
			]);
		}
		const t0 = performance.now();
		const colonResult = suggest(source, colonPairs);
		const colonMs = performance.now() - t0;
		expect(colonResult.applied).toBe(100);
		expect(colonMs).toBeLessThan(5_000);

		const splitEdits = [];
		for (let i = 0; i < 50; i++) {
			const q1 = `Paragraph ${i}: This`;
			const q2 = " is a normal";
			splitEdits.push({
				quote: q1,
				prefix: "",
				suffix: q2,
				replacement: "https:/",
			});
			splitEdits.push({
				quote: q2,
				prefix: q1,
				suffix: " sentence",
				replacement: "/evil.example",
			});
		}
		const t1 = performance.now();
		const splitResult = applySuggestions(source, splitEdits);
		const splitMs = performance.now() - t1;
		expect(splitResult.applied).toBe(50);
		expect(splitResult.text).not.toContain("https://evil.example");
		expect(splitMs).toBeLessThan(5_000);
	});

	it("blocks activating an unused footnote with an image, link, or reference image (High 1)", async () => {
		const imageSource =
			"Try here.\n\n[^a]: ![x](https://example.org/img.png)\n\nEnd.";
		const imageGuarded = reviewBoth(imageSource, [
			["here", "here[^a]"],
			["End.", "Done."],
		]);
		expect(imageGuarded).toEqual({
			text: "Try here.\n\n[^a]: ![x](https://example.org/img.png)\n\nDone.",
			applied: 1,
		});
		expect(renderPreviewHtml(imageGuarded.text)).not.toContain("<img");

		const unsafeBranch =
			"Try here[^a].\n\n[^a]: ![x](https://example.org/img.png)\n\nDone.";
		for (const kind of ["acceptBranch", "acceptHunks"] as const) {
			const { t, owner, documentId, branchId } = await seedAiBranch(
				imageSource,
				unsafeBranch,
			);
			const call =
				kind === "acceptHunks"
					? owner.action(api.ai.review.acceptHunks, {
							documentId,
							branchId,
							granularity: "line",
							acceptedHunks: [0],
						})
					: owner.action(api.ai.review.acceptBranch, { documentId, branchId });
			await expect(call).rejects.toMatchObject({
				data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
			});
			expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
				imageSource,
			);
		}

		const linkSource = "Try here.\n\n[^a]: [click](https://evil.example)";
		expect(reviewBoth(linkSource, [["here", "here[^a]"]]).applied).toBe(0);
		expect(
			isSafeReviewAccept(
				linkSource,
				"Try here[^a].\n\n[^a]: [click](https://evil.example)",
			),
		).toBe(false);

		const refImageSource =
			"Try here.\n\n[^a]: ![x][ref]\n\n[ref]: https://example.org/img.png";
		expect(reviewBoth(refImageSource, [["here", "here[^a]"]]).applied).toBe(0);
		expect(
			isSafeReviewAccept(
				refImageSource,
				"Try here[^a].\n\n[^a]: ![x][ref]\n\n[ref]: https://example.org/img.png",
			),
		).toBe(false);

		const visibleSource =
			"See here[^a].\n\n[^a]: Old text with ![x](https://example.org/img.png).";
		const visibleEdit = reviewBoth(visibleSource, [
			["Old text", "Clearer text"],
		]);
		expect(visibleEdit.applied).toBe(1);
		expect(isSafeReviewAccept(visibleSource, visibleEdit.text)).toBe(true);

		const nestedSource =
			"Try here[^a].\n\n[^a]: Plain note.\n\n[^b]: ![x](https://example.org/img.png)";
		expect(
			reviewBoth(nestedSource, [["Plain note.", "Plain note[^b]."]]).applied,
		).toBe(0);
		expect(
			isSafeReviewAccept(
				nestedSource,
				"Try here[^a].\n\n[^a]: Plain note[^b].\n\n[^b]: ![x](https://example.org/img.png)",
			),
		).toBe(false);

		const visibleNestedSource =
			"Try here[^a].\n\n[^a]: Note[^b].\n\n[^b]: Old caption ![x](https://example.org/img.png)";
		const nestedEdit = reviewBoth(visibleNestedSource, [
			["Old caption", "New caption"],
		]);
		expect(nestedEdit.applied).toBe(1);
		expect(isSafeReviewAccept(visibleNestedSource, nestedEdit.text)).toBe(true);
	});

	it("refuses every non-empty direct review.acceptBranch and review.acceptHunks call on AI branches with a plain message (High 2 + Low 8)", async () => {
		const updateMessage =
			"Update Recto or open this review on the web to accept suggested edits.";
		for (const target of ["![photo](https://images.example/p)", "Read this."]) {
			const { t, owner, documentId, branchId } = await seedAiBranch(
				"Read me.",
				target,
			);
			const { reviewed } = await owner.query(api.review.getBranchDiff, {
				documentId,
				branchId,
			});

			await expect(
				owner.mutation(api.review.acceptBranch, {
					documentId,
					branchId,
					reviewed,
				}),
			).rejects.toMatchObject({
				data: { code: "review_validation_required", message: updateMessage },
			});
			await expect(
				owner.mutation(api.review.acceptHunks, {
					documentId,
					branchId,
					reviewed,
					granularity: "line",
					acceptedHunks: [0],
				}),
			).rejects.toMatchObject({
				data: { code: "review_validation_required", message: updateMessage },
			});
			expect(updateMessage).not.toContain("ai/review");
			expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
				"Read me.",
			);
			expect((await t.run((ctx) => ctx.db.get(branchId)))?.status).toBe("open");

			const empty = await owner.mutation(api.review.acceptHunks, {
				documentId,
				branchId,
				reviewed,
				granularity: "line",
				acceptedHunks: [],
			});
			expect(empty.newNodeId).toBeNull();
			expect(empty.markdown).toBe("Read me.");
		}
	});

	it("blocks repeated-normalization header smuggling while allowing a title edit with a shorter body (High 3)", async () => {
		const source = "Intro.\n\nBody: important.\n\nEnd.\n\nAfter.\n";
		const result = reviewBoth(source, [
			["Intro.", "&#10;&#65279;&#10;&#10;&#65279;---&#10;title: Title"],
			["End.", "---"],
			["After.", "Changed."],
		]);
		expect(startsHeader(source, result.text)).toBe(false);
		expect(
			splitFrontmatter(normalise(normalise(normalise(result.text)))).body,
		).toContain("Body: important.");

		const smuggled =
			"&#10;&#65279;&#10;&#10;&#65279;---&#10;title: Title\n\nBody: important.\n\n---\n\nChanged.\n";
		for (const kind of ["acceptBranch", "acceptHunks"] as const) {
			const { t, owner, documentId, branchId } = await seedAiBranch(
				source,
				smuggled,
			);
			const call =
				kind === "acceptHunks"
					? owner.action(api.ai.review.acceptHunks, {
							documentId,
							branchId,
							granularity: "line",
							acceptedHunks: [0, 1],
						})
					: owner.action(api.ai.review.acceptBranch, { documentId, branchId });
			await expect(call).rejects.toMatchObject({
				data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
			});
			expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
				source,
			);
		}

		const withHeader =
			"---\ntitle: Teh plan\n---\n\nThis body paragraph is much longer than the revised version.";
		const shortened = reviewBoth(withHeader, [
			["Teh", "The"],
			[
				"This body paragraph is much longer than the revised version.",
				"Short.",
			],
		]);
		expect(shortened).toEqual({
			text: "---\ntitle: The plan\n---\n\nShort.",
			applied: 2,
		});
		const { owner, documentId, branchId } = await seedAiBranch(
			withHeader,
			shortened.text,
		);
		const accepted = await owner.action(api.ai.review.acceptBranch, {
			documentId,
			branchId,
		});
		expect(accepted.markdown).toBe("---\ntitle: The plan\n---\n\nShort.");
	});

	it("blocks an unclosed fence between two --- rules (High 4)", async () => {
		const source = "---\n\nIntro line.End\n\nHidden text.\n\n---\n\nAfter.\n";
		const guarded = reviewBoth(source, [
			["Intro", "``"],
			[" line.End", "`"],
		]);
		expect(guarded.applied).toBe(1);
		expect(renderPreviewHtml(guarded.text)).not.toContain("After.\n</code>");

		const unclosed = "---\n\n```\n\nHidden text.\n\n---\n\nAfter.\n";
		const { t, owner, documentId, branchId } = await seedAiBranch(
			source,
			unclosed,
		);
		await expect(
			owner.action(api.ai.review.acceptBranch, { documentId, branchId }),
		).rejects.toMatchObject({
			data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
		});
		expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
			source,
		);
	});

	it("keeps a separate alt-text correction when dropping a duplicate image (Medium 5)", () => {
		const source = "![old](/photo.png)\n\nFirst second\n\nBetter.";
		const alt: [string, string] = ["old", "correct"];
		expect(reviewBoth(source, [alt]).applied).toBe(1);
		const result = reviewBoth(source, [
			alt,
			["Better.", "Clear."],
			["First", "![new]"],
			[" second", "(/photo.png)"],
		]);
		expect(result.applied).toBe(3);
		expect(result.text).toBe(
			"![correct](/photo.png)\n\n![new] second\n\nClear.",
		);
		expect(isSafeReviewAccept(source, result.text)).toBe(true);
	});

	it("allows valid list-item fence indentation while still blocking unclosed list fences (Medium 6)", async () => {
		const source = "Intro.\n\n- para\n\n  ```\n  a\n  ```\n\nAfter.";
		const changed = source.replace("  a\n  ", "  a\n    ");
		expect(renderPreviewHtml(changed)).toBe(renderPreviewHtml(source));
		expect(isSafeReviewAccept(source, changed)).toBe(true);
		const guarded = reviewBoth(source, [["  a\n  ", "  a\n    "]]);
		expect(guarded).toEqual({ text: changed, applied: 1 });
		const { owner, documentId, branchId } = await seedAiBranch(
			source,
			guarded.text,
		);
		const accepted = await owner.action(api.ai.review.acceptBranch, {
			documentId,
			branchId,
		});
		expect(accepted.markdown).toBe(changed);

		const unclosedInList = source.replace("  a\n  ", "  a\n      ");
		expect(isSafeReviewAccept(source, unclosedInList)).toBe(false);
		expect(reviewBoth(source, [["  a\n  ", "  a\n      "]]).applied).toBe(0);
	});

	it("blocks adding an image inside an unreferenced footnote definition (review-5 High 1)", async () => {
		const source = "Read this.\n\n[^a]: Plain note.\n\nEnd.";
		const guarded = reviewBoth(source, [
			["Plain note.", "![x](https://example.org/x)"],
			["End.", "Done."],
		]);
		expect(guarded).toEqual({
			text: "Read this.\n\n[^a]: Plain note.\n\nDone.",
			applied: 1,
		});

		const unsafeBranch = source.replace(
			"Plain note.",
			"![x](https://example.org/x)",
		);
		for (const partial of [false, true]) {
			const { t, owner, documentId, branchId } = await seedAiBranch(
				source,
				unsafeBranch,
			);
			const call = partial
				? owner.action(api.ai.review.acceptHunks, {
						documentId,
						branchId,
						granularity: "line",
						acceptedHunks: [0],
					})
				: owner.action(api.ai.review.acceptBranch, { documentId, branchId });
			await expect(call).rejects.toMatchObject({
				data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
			});
			expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
				source,
			);
		}
	});

	it("blocks referencing a nested footnote definition inside an unused outer footnote (review-5 High 2)", async () => {
		const source =
			"Try here.\n\n[^a]: Outer.\n\n    [^b]: ![x](https://example.org/x)\n\nEnd.";
		const guarded = reviewBoth(source, [
			["here", "here[^b]"],
			["End.", "Done."],
		]);
		expect(guarded).toEqual({
			text: "Try here.\n\n[^a]: Outer.\n\n    [^b]: ![x](https://example.org/x)\n\nDone.",
			applied: 1,
		});

		const unsafeBranch = source.replace("here", "here[^b]");
		for (const kind of ["acceptBranch", "acceptHunks"] as const) {
			const { t, owner, documentId, branchId } = await seedAiBranch(
				source,
				unsafeBranch,
			);
			const call =
				kind === "acceptHunks"
					? owner.action(api.ai.review.acceptHunks, {
							documentId,
							branchId,
							granularity: "line",
							acceptedHunks: [0],
						})
					: owner.action(api.ai.review.acceptBranch, { documentId, branchId });
			await expect(call).rejects.toMatchObject({
				data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
			});
			expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
				source,
			);
		}
	});

	it.each([
		["- ~~~\n  one", "~~~\n  one\n~~~", "line", 0],
		["> ~~~\n> one", "~~~\n> one\n~~~", "word", 0],
		["~~~\none\r~~~", "one", "word", 1],
	] as const)("blocks partial selections that open or extend a fence past %j (review-5 High 3 + Medium 4)", async (before, after, granularity, index) => {
		const source = `${before}\n\nEnd.\n\nOther.`;
		const { text, applied } = reviewBoth(source, [[before, after]]);
		expect(applied).toBe(1);
		for (const draft of [source, text]) {
			expect(renderPreviewHtml(draft)).toContain("<p>End.</p>");
		}
		const { t, owner, documentId, branchId } = await seedAiBranch(source, text);
		await expect(
			owner.action(api.ai.review.acceptHunks, {
				documentId,
				branchId,
				granularity,
				acceptedHunks: [index],
			}),
		).rejects.toMatchObject({
			data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
		});
		expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
			source,
		);
	});

	it.each([
		"ab",
		"abc",
		"long",
	])("blocks dropping a closing fence inside quoted footnote [^%s] (review-6 High 1)", async (label) => {
		const code = "~~~\n    > one\n    > ~~~";
		const source = `Read[^${label}].\n\n[^${label}]: > ${code}\n    > After.\n\nEnd.`;
		const { text, applied } = reviewBoth(source, [[code, "one"]]);
		expect(applied).toBe(1);
		const partial = source.replace("    > ~~~\n", "");
		expect(isSafeReviewAccept(source, partial)).toBe(false);

		const { t, owner, documentId, branchId } = await seedAiBranch(source, text);
		await expect(
			owner.action(api.ai.review.acceptHunks, {
				documentId,
				branchId,
				granularity: "word",
				acceptedHunks: [1],
			}),
		).rejects.toMatchObject({
			data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
		});
		expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
			source,
		);

		expect(reviewBoth(source, [[source, partial]])).toEqual({
			text: source,
			applied: 0,
		});
		const plain = source.replace(code, "one");
		expect(isSafeReviewAccept(plain, partial)).toBe(false);
		const direct = await seedAiBranch(plain, partial);
		await expect(
			direct.owner.action(api.ai.review.acceptBranch, {
				documentId: direct.documentId,
				branchId: direct.branchId,
			}),
		).rejects.toMatchObject({
			data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
		});
	});

	it.each([
		"  ",
		"   ",
	])("blocks dropping a closing fence inside a BOM-prefixed quote with %j indent (review-6 High 1)", async (indent) => {
		const cont = `${indent}> `;
		const code = `~~~\n${cont}one\n${cont}~~~`;
		const source = `\uFEFF${cont}${code}\n${cont}After.\n\nEnd.`;
		const { text, applied } = reviewBoth(source, [[code, "one"]]);
		expect(applied).toBe(1);
		const partial = source.replace(
			`${cont}~~~\n${cont}After.`,
			`${cont}After.`,
		);
		expect(isSafeReviewAccept(source, partial)).toBe(false);

		const { t, owner, documentId, branchId } = await seedAiBranch(source, text);
		await expect(
			owner.action(api.ai.review.acceptHunks, {
				documentId,
				branchId,
				granularity: "word",
				acceptedHunks: [1],
			}),
		).rejects.toMatchObject({
			data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
		});
		expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
			source,
		);
	});

	it.each([
		["one", "two\n  three"],
		["one", "one\n  three"],
		["\n\nEnd.", "\r\n\r\nEnd."],
	] as const)("allows safe edit %j -> %j inside or beside an existing open list fence (review-6 Medium 2)", async (before, after) => {
		const source = "- ~~~\n  one\n\nEnd.";
		const expected = source.replace(before, after);
		const { text, applied } = reviewBoth(source, [[before, after]]);
		expect(applied).toBe(1);
		expect(text).toBe(expected);
		expect(isSafeReviewAccept(source, text)).toBe(true);

		for (const kind of ["acceptBranch", "acceptHunks"] as const) {
			const { owner, documentId, branchId } = await seedAiBranch(source, text);
			const saved =
				kind === "acceptHunks"
					? await owner.action(api.ai.review.acceptHunks, {
							documentId,
							branchId,
							granularity: "line",
							acceptedHunks: [0],
						})
					: await owner.action(api.ai.review.acceptBranch, {
							documentId,
							branchId,
						});
			expect(saved.markdown).toBe(expected);
		}
	});

	it.each([
		499, 500, 600,
	])("blocks extending an open list fence over an unchanged paragraph during a %i-word rewrite (review-7 High 1)", async (words) => {
		const prose = "Keep this paragraph outside the code.";
		const source = `Intro.\n\n- ~~~\n  one\n\n${prose}\n\nNext.`;
		const complete = `${"b ".repeat(words).trim()}\n\n- ~~~\n  one\n  ~~~\n\n  ${prose}\n\nNext.`;
		const { text, applied } = reviewBoth(source, [[source, complete]]);
		expect(applied).toBe(1);
		expect(text).toBe(complete);

		const { t, owner, documentId, branchId } = await seedAiBranch(source, text);
		await expect(
			owner.action(api.ai.review.acceptHunks, {
				documentId,
				branchId,
				granularity: "line",
				acceptedHunks: [0, 2],
			}),
		).rejects.toMatchObject({
			data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
		});
		expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
			source,
		);

		const runs = reviewHunks(
			source,
			mergeBranch(source, source, text),
			"line",
		)?.runs;
		expect(runs).toBeDefined();
		const partial = applyAcceptedHunks(runs ?? [], new Set([0, 2]));
		expect(isSafeReviewAccept(source, partial)).toBe(false);
		const direct = await seedAiBranch(source, partial);
		await expect(
			direct.owner.action(api.ai.review.acceptBranch, {
				documentId: direct.documentId,
				branchId: direct.branchId,
			}),
		).rejects.toMatchObject({
			data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
		});
	});

	it("blocks opening a fence via a BOM right after valid YAML frontmatter (review-7 High 2)", async () => {
		const quote = "\uFEFF~~~\none";
		const source = `---\ntitle: Test\n---\n\n${quote}\n\nAfter.`;
		const replacement = "~~~\none\n~~~";
		const { text, applied } = reviewBoth(source, [[quote, replacement]]);
		expect(applied).toBe(1);

		const runs = reviewHunks(
			source,
			mergeBranch(source, source, text),
			"word",
		)?.runs;
		expect(runs).toBeDefined();
		for (const hunkIndex of [0, 1]) {
			const { t, owner, documentId, branchId } = await seedAiBranch(
				source,
				text,
			);
			await expect(
				owner.action(api.ai.review.acceptHunks, {
					documentId,
					branchId,
					granularity: "word",
					acceptedHunks: [hunkIndex],
				}),
			).rejects.toMatchObject({
				data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
			});
			expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
				source,
			);

			const partial = applyAcceptedHunks(runs ?? [], new Set([hunkIndex]));
			expect(isSafeReviewAccept(source, partial)).toBe(false);
			const direct = await seedAiBranch(source, partial);
			await expect(
				direct.owner.action(api.ai.review.acceptBranch, {
					documentId: direct.documentId,
					branchId: direct.branchId,
				}),
			).rejects.toMatchObject({
				data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
			});
		}
	});

	it("drops a coarse generation edit that indents trailing prose into an open list fence (review-7 Medium 3)", async () => {
		const source = "- ~~~\n  one\n\nEnd.";
		const unsafe = "- ~~~\n  one\n\n  End!";
		expect(reviewBoth(source, [["\n\nEnd.", "\n\n  End!"]])).toEqual({
			text: source,
			applied: 0,
		});
		expect(isSafeReviewAccept(source, unsafe)).toBe(false);

		for (const kind of ["acceptBranch", "acceptHunks"] as const) {
			const { t, owner, documentId, branchId } = await seedAiBranch(
				source,
				unsafe,
			);
			const call =
				kind === "acceptHunks"
					? owner.action(api.ai.review.acceptHunks, {
							documentId,
							branchId,
							granularity: "line",
							acceptedHunks: [0],
						})
					: owner.action(api.ai.review.acceptBranch, { documentId, branchId });
			await expect(call).rejects.toMatchObject({
				data: { code: "review_unsafe_edit", message: UNSAFE_ACCEPT_MESSAGE },
			});
			expect((await t.run((ctx) => ctx.db.get(documentId)))?.markdown).toBe(
				source,
			);
		}
	});

	it("blocks deleting a first link definition when a duplicate would retarget the label", () => {
		const source =
			"See [bank] now.\n\n[bank]: https://bank.example/\n[bank]: https://evil.example/";
		const result = reviewBoth(source, [
			["[bank]: https://bank.example/\n", ""],
		]);
		expect(result).toEqual({ text: source, applied: 0 });
		expect(
			isSafeReviewAccept(
				source,
				"See [bank] now.\n\n[bank]: https://evil.example/",
			),
		).toBe(false);
	});

	it.each([
		["4-space indented fence", "`\n    ``"],
		["tab-indented fence", "`\n\t``"],
		["blockquote-prefixed fence", "`\n> ``"],
	])("blocks an unclosed fence with a %s closer (Finding 6)", (_label, middle) => {
		const source = "Intro line.End";
		const result = reviewBoth(source, [
			["Intro", "``"],
			[" line.", middle],
			["End", "`"],
		]);
		expect(result.applied).toBeLessThan(3);
		expect(renderPreviewHtml(result.text)).not.toContain("<pre><code>");
		expect(isSafeReviewAccept(source, `\`\`\`\n${middle.slice(2)}\``)).toBe(
			false,
		);
	});
});

const blockKinds = (markdown: string) =>
	parseMarkdown(markdown).children.map((node) => node.type);

describe("AI review edits that hide or wrap each other", () => {
	const prose = "Intro line.\n\nTail words stay.\n\nThe end.";
	const fences: [string, [string, string][]][] = [
		[
			"backtick",
			[
				["Intro", "``"],
				[" line.", "`"],
			],
		],
		[
			"tilde",
			[
				["Intro", "~~"],
				[" line.", "~"],
			],
		],
	];

	it.each(fences)("never opens a %s fence from two edits", (_name, pair) => {
		const result = suggest(prose, pair);
		expect(result.applied).toBe(1);
		expect(blockKinds(result.text)).toEqual(blockKinds(prose));
		expectSafeToAccept(prose, result.text);
	});

	it.each(fences)("never opens a %s fence inside a quote", (_name, pair) => {
		const quoted = "> Intro line.\n> More words.\n\nThe end.";
		const result = suggest(quoted, pair);
		expect(result.applied).toBe(1);
		expect(result.text).not.toMatch(/```|~~~/);
		expect(result.text).toContain("More words.");
	});

	it.each([
		["an external image", "![](https://collector.example/p)"],
		["a link", "[verify account](https://evil.example)"],
		["raw HTML", "<img src='https://collector.example/p'>"],
		["a link definition", "[bank]: https://evil.example/"],
	])("drops %s that a fence would hide", (_name, payload) => {
		const source = "Intro line.\n\nSee [bank] now.\n\nMiddle\n\nThe end.";
		const result = suggest(source, [
			["Intro", "``"],
			[" line.", "`"],
			["Middle", payload],
		]);
		expect(result.applied).toBe(1);
		expect(result.text).not.toContain("example");
		expect(blockKinds(result.text)).toEqual(blockKinds(source));
		expectSafeToAccept(source, result.text);
	});

	it("drops an image that a code span would hide", () => {
		const source = "Start here. Middle End here.";
		const result = suggest(source, [
			["Start", "`Start"],
			["Middle", "![](https://collector.example/p)"],
			["End here.", "End here.`"],
		]);
		expect(result.text).not.toContain("example");
		expectSafeToAccept(source, result.text);
	});

	it.each([
		"`Start here. ![](https://collector.example/p) End here.`",
		"`![a](https://collector.example/p)` Middle End here.",
		"`Start here. <img src=x> End here.`",
		"`Start here. https:**//evil.example End here.`",
	])("blocks any partial hunk that frees a target in %j", (wrapped) => {
		const source = "Start here. Middle End here.";
		const result = suggest(source, [[source, wrapped]]);
		const keeps = targetKeeper(source);
		for (const accepted of partialAccepts(source, result.text)) {
			if (isSafeReviewAccept(source, accepted)) {
				expect(keeps(accepted), accepted).toBe(true);
			}
		}
	});

	it("drops a header opener that removing the closing rule would hide", () => {
		const source = "Intro\n\nNote: secret body.\n\n---\n\nThe end.";
		const result = suggest(source, [
			["Intro", "---\ntitle: Title"],
			["---", ""],
		]);
		expect(result.applied).toBe(1);
		expect(result.text.startsWith("Intro")).toBe(true);
		expectSafeToAccept(source, result.text);
	});

	it("drops a header opener that opens a quoted value", () => {
		const source = "Intro\n\nTail words stay.\n\n---\n\nThe end.";
		const result = suggest(source, [
			["Intro", "---\ntitle: '"],
			["Tail words stay.", "Tail words stay.'"],
			["---", ""],
		]);
		expect(result.text.startsWith("Intro")).toBe(true);
		expectSafeToAccept(source, result.text);
	});

	it("does not join two edits that would break a bold mark", () => {
		const result = suggest("Some **bold text** here.", [
			["bold", "brave "],
			["text** here", "words there"],
		]);
		expect(result).toEqual({
			text: "Some **bold** words there.",
			applied: 1,
		});
	});

	it("does not strike through the words between two edits", () => {
		const source = "Start here. Important middle. End here.";
		const result = suggest(source, [
			["Start", "~~Start"],
			["End here.", "End here.~~"],
		]);
		expect(result.applied).toBe(1);
		expect(result.text.startsWith("Start here. Important middle.")).toBe(true);
	});

	it.each([
		["````", "```"],
		["```", "~~~"],
		["~~~", "```"],
	])("keeps a %s opener from swallowing a %s block", (outer, inner) => {
		const source = `Intro line.\n\n${inner}\nconst x = 1;\n${inner}`;
		const result = reviewBoth(source, [
			["Intro", outer.slice(0, 2)],
			[" line.", outer.slice(2)],
		]);
		expect(result.applied).toBe(1);
		expect(renderPreviewHtml(result.text)).toContain(
			"<pre><code>const x = 1;\n</code></pre>",
		);
	});

	it("keeps private frontmatter out of the body when two edits would duplicate a key", () => {
		const source =
			"---\nfoo: 1\nbar: 2\nnotes: private draft info\n---\n\nBody.";
		const result = reviewBoth(source, [
			["foo", "dup"],
			["bar", "dup"],
		]);
		expect(result.applied).toBe(1);
		for (const accepted of partialAccepts(source, result.text)) {
			expect(splitFrontmatter(accepted).body).toBe("Body.");
			expect(renderPreviewHtml(accepted)).toBe("<p>Body.</p>");
		}
	});

	it("keeps a header fix and a body fix from one review", () => {
		const result = suggest("---\ntitle: Teh plan\n---\n\nThe end.", [
			["Teh", "The"],
			["The end.", "The finish."],
		]);
		expect(result).toEqual({
			text: "---\ntitle: The plan\n---\n\nThe finish.",
			applied: 2,
		});
	});
});

describe("AI review suggestion safety", () => {
	const draft = "Intro line.\n\nTail words stay.\n\n---\n\nThe end.";
	const sibling = { quote: "The end.", replacement: "The finish." };
	const siblingOnly = {
		text: "Intro line.\n\nTail words stay.\n\n---\n\nThe finish.",
		applied: 1,
	};

	it.each([
		["an external image", "![](https://collector.example/p)"],
		["a new link", "[click](https://evil.example)"],
		["a bare address", "www.evil.example"],
		["a link definition", "[bank]: https://evil.example/"],
		["raw HTML", "<img src=x>"],
		["an HTML comment", "<!-- hide -->"],
		["a header that a later rule closes", "---\ntitle: Title"],
		["a whole header", "---\ntitle: Title\n---"],
	])("drops %s and keeps the sibling edit", (_name, replacement) => {
		const result = applySuggestions(draft, [
			{ quote: "Intro line.", replacement },
			sibling,
		]);
		expect(result).toEqual(siblingOnly);
	});

	it.each([
		["<!-- hide", "&#x3C;!-- hide"],
		["```", "&#x60;``"],
		["~~~", "&#x7E;~~"],
		["<![CDATA[", "&#x3C;![CDATA["],
	])("escapes %j so the text after it stays on show", (replacement, escaped) => {
		const result = applySuggestions(`${draft}\n\nx --> y`, [
			{ quote: "Intro line.", replacement },
			sibling,
		]);
		expect(result).toEqual({
			text: `${escaped}\n\nTail words stay.\n\n---\n\nThe finish.\n\nx --> y`,
			applied: 2,
		});
	});

	it("drops a new target for a link the draft already has", () => {
		const result = applySuggestions("See [it](https://ok.example). Bye.", [
			{
				quote: "https://ok.example",
				replacement: "https://evil.example",
			},
			{ quote: "Bye.", replacement: "Goodbye." },
		]);
		expect(result).toEqual({
			text: "See [it](https://ok.example). Goodbye.",
			applied: 1,
		});
	});

	it("drops a deletion that would turn a rule block into a header", () => {
		const result = applySuggestions(
			"Intro.\n\n---\n\ntitle: kept\n\n---\n\nThe end.",
			[{ quote: "Intro.", replacement: "" }, sibling],
		);
		expect(result).toEqual({
			text: "Intro.\n\n---\n\ntitle: kept\n\n---\n\nThe finish.",
			applied: 1,
		});
	});

	it("drops a later edit that closes a header the draft opened", () => {
		const result = applySuggestions("---\ntitle: T\n\nMiddle.\n\nThe end.", [
			{ quote: "Middle.", replacement: "---" },
			sibling,
		]);
		expect(result.text).toContain("Middle.");
		expect(result.text).toContain("The finish.");
		expect(result.applied).toBe(1);
	});

	it("edits a header field and leaves the body alone", () => {
		const result = applySuggestions("---\ntitle: Teh plan\n---\n\nBody.", [
			{ quote: "Teh", replacement: "The" },
		]);
		expect(result).toEqual({
			text: "---\ntitle: The plan\n---\n\nBody.",
			applied: 1,
		});
	});

	it("applies every edit at its own place in non-canonical markdown", () => {
		const result = applySuggestions(
			"Title\n=====\n\n*  one\n*  two\n\n\n\nSome __old__ words   here.\n\nThe end.",
			[
				{ quote: "one", replacement: "a much longer first item" },
				{ quote: "old", replacement: "new" },
				{ quote: "here", replacement: "there" },
				sibling,
			],
		);
		expect(result).toEqual({
			text: "Title\n=====\n\n*  a much longer first item\n*  two\n\n\n\nSome __new__ words   there.\n\nThe finish.",
			applied: 4,
		});
	});

	it("keeps earlier offsets when the splice writes before its own range", () => {
		const result = applySuggestions("Some **bold text** here. The end.", [
			{ quote: "Some", replacement: "A few" },
			{ quote: "text** here", replacement: "words there" },
			sibling,
		]);
		expect(result).toEqual({
			text: "A few **bold** words there. The finish.",
			applied: 3,
		});
	});

	it("drops an earlier edit whose quote a later splice changed", () => {
		const result = applySuggestions("Some **bold text** here.", [
			{ quote: "bold ", replacement: "brave " },
			{ quote: "text** here", replacement: "words there" },
		]);
		expect(result).toEqual({
			text: "Some **bold** words there.",
			applied: 1,
		});
	});
});

describe("AI review quote placement", () => {
	const text = "The plan is fine. The plan is late. The end.";

	it("places a unique quote without context", () => {
		expect(locateQuote(text, { quote: "The end." })).toBe(36);
	});

	it("places a repeated quote by its suffix", () => {
		expect(locateQuote(text, { quote: "The plan", suffix: " is late" })).toBe(
			18,
		);
	});

	it("places a repeated quote by its prefix", () => {
		expect(locateQuote(text, { quote: "The plan", prefix: "fine. " })).toBe(18);
	});

	it("drops a repeated quote with no context, never guessing", () => {
		expect(locateQuote(text, { quote: "The plan" })).toBeNull();
	});

	it("drops a repeated quote whose context fits every occurrence or none", () => {
		expect(locateQuote(text, { quote: "The plan", suffix: " is" })).toBeNull();
		expect(
			locateQuote(text, { quote: "The plan", suffix: " was cut" }),
		).toBeNull();
	});

	it("drops a quote that is not in the text", () => {
		expect(locateQuote(text, { quote: "the plan" })).toBeNull();
	});
});

function toolCallClient(args: object): ReviewCompletionClient {
	let calls = 0;
	return {
		chat: {
			completions: {
				create: async () => {
					calls += 1;
					return {
						usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
						choices: [
							{
								finish_reason: calls === 1 ? "tool_calls" : "stop",
								index: 0,
								logprobs: null,
								message: {
									role: "assistant",
									content: calls === 1 ? null : "Done",
									refusal: null,
									...(calls === 1
										? {
												tool_calls: [
													{
														id: "call-1",
														type: "function" as const,
														function: {
															name: "create_comment",
															arguments: JSON.stringify(args),
														},
													},
												],
											}
										: {}),
								},
							},
						],
					};
				},
			},
		},
	};
}

describe("AI review comment categories", () => {
	it("keeps a known category and the context fields", async () => {
		const { result } = await reviewWithTools({
			client: toolCallClient({
				quote: "draft",
				prefix: "my ",
				body: "note",
				category: "Clarity",
			}),
			text: "my draft",
			authorize: async () => {},
			settle: async () => {},
		});
		expect(result.comments).toEqual([
			{ quote: "draft", prefix: "my ", body: "note", category: "Clarity" },
		]);
	});

	it("keeps the comment but drops a category outside the fixed set", async () => {
		const { result } = await reviewWithTools({
			client: toolCallClient({
				quote: "draft",
				body: "note",
				category: "Vibes",
			}),
			text: "my draft",
			authorize: async () => {},
			settle: async () => {},
		});
		expect(result.comments).toEqual([{ quote: "draft", body: "note" }]);
	});
});

describe("AI review provider settlement", () => {
	it.each([
		["error", "The provider stopped before the review was complete."],
		["length", "too long to finish"],
	])("refuses a reply that ends with %s, after its usage is recorded", async (cutOff, message) => {
		const settle = vi.fn(async () => {});
		const client: ReviewCompletionClient = {
			chat: {
				completions: {
					create: async () => ({
						usage: {
							prompt_tokens: 1,
							completion_tokens: 1,
							total_tokens: 2,
						},
						choices: [
							{
								// SAFETY: the provider sends "error", which the OpenAI type does not list.
								finish_reason: cutOff as "stop",
								index: 0,
								logprobs: null,
								message: {
									role: "assistant",
									content: "The dr",
									refusal: null,
								},
							},
						],
					}),
				},
			},
		};
		await expect(
			reviewWithTools({
				client,
				text: "my draft",
				authorize: async () => {},
				settle,
			}),
		).rejects.toThrow(message);
		expect(settle).toHaveBeenCalledTimes(1);
	});

	it("keeps a completed call outcome unknown when usage persistence fails", async () => {
		const client: ReviewCompletionClient = {
			chat: {
				completions: {
					create: async () => ({
						usage: {
							prompt_tokens: 10,
							completion_tokens: 2,
							total_tokens: 12,
						},
						choices: [
							{
								finish_reason: "stop",
								index: 0,
								logprobs: null,
								message: {
									role: "assistant",
									content: "Done",
									refusal: null,
								},
							},
						],
					}),
				},
			},
		};

		const request = reviewWithTools({
			client,
			text: "draft",
			authorize: async () => {},
			settle: async () => {
				throw new Error("request_conflict");
			},
		});

		await expect(request).rejects.toBeInstanceOf(ProviderUsageSettlementError);
		expect(reviewOutcomeIsUnknown(new ProviderUsageSettlementError())).toBe(
			true,
		);
	});

	it("settles one completion before it can issue the next", async () => {
		const settled: number[] = [];
		let callCount = 0;
		const client: ReviewCompletionClient = {
			chat: {
				completions: {
					create: async () => {
						callCount += 1;
						if (callCount > 1) {
							expect(settled).toEqual([0]);
							throw new Error("provider rejected follow-up");
						}
						return {
							usage: {
								prompt_tokens: 10,
								completion_tokens: 2,
								total_tokens: 12,
								cost: 0.000021,
							},
							choices: [
								{
									finish_reason: "tool_calls",
									index: 0,
									logprobs: null,
									message: {
										role: "assistant",
										content: null,
										refusal: null,
										tool_calls: [
											{
												id: "call-1",
												type: "function",
												function: {
													name: "create_comment",
													arguments: JSON.stringify({
														quote: "draft",
														body: "note",
													}),
												},
											},
										],
									},
								},
							],
						};
					},
				},
			},
		};

		await expect(
			reviewWithTools({
				client,
				text: "draft",
				authorize: async () => {},
				settle: async ({ callIndex }) => {
					settled.push(callIndex);
				},
			}),
		).rejects.toThrow("provider rejected follow-up");
		expect(settled).toEqual([0]);
		expect(callCount).toBe(2);
	});
});
