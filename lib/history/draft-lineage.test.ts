import { describe, expect, it } from "vitest";

import type { DraftRecord } from "@/lib/sync/draft-buffer";

import { placeDraft } from "./draft-lineage";
import { type DocNode, indexNodes } from "./materialize";
import { computePatch, encodePatch } from "./patch";

function node(
	nodeId: string,
	parentNodeId: string | null,
	parentText: string,
	text: string,
): DocNode {
	return {
		nodeId,
		parentNodeId,
		patch: encodePatch(computePatch(parentText, text)),
		snapshot: parentNodeId === null ? text : undefined,
	};
}

const TREE = indexNodes([
	node("root", null, "", "One."),
	node("mine", "root", "One.", "One. Two."),
	node("head", "mine", "One. Two.", "One. Two. Three."),
	node("sibling", "root", "One.", "One. Other."),
]);

function place(draft: Partial<DraftRecord>, headNodeId = "head") {
	return placeDraft({
		draft: { markdown: "", updatedAt: 1, ...draft },
		headNodeId,
		nodesById: TREE,
	});
}

describe("placeDraft", () => {
	it("branches a draft from its base when another writer moved the head", () => {
		expect(
			place({
				markdown: "One. Mine.",
				baseNodeIds: ["root"],
				serverHeadNodeIds: ["root"],
			}),
		).toEqual({ kind: "branch", nodeId: "root" });
	});

	it("never moves the document to a suggestion that an older version had opened", () => {
		const suggestion = {
			...node("suggestion", "head", "One. Two. Three.", "One. Two. Four."),
			origin: "review:someone",
		};
		const nodesById = new Map(TREE).set(suggestion.nodeId, suggestion);
		const place = (draft: Partial<DraftRecord>) =>
			placeDraft({
				draft: {
					markdown: "One. Two. Four.",
					updatedAt: 1,
					serverHeadNodeIds: ["head"],
					...draft,
				},
				headNodeId: "head",
				nodesById,
			});
		expect(
			place({ projectionKind: "pointer", pointerNodeId: "suggestion" }),
		).toEqual({ kind: "landed", superseded: false });
		expect(
			place({ markdown: "One. Two. Four. Mine.", baseNodeIds: ["suggestion"] }),
		).toEqual({ kind: "resume", nodeId: "head", baseKnown: false });
	});

	it("treats a base whose text cannot be read as an unknown base", () => {
		const cutOff = {
			...node("cut-off", "deleted", "", ""),
			patch: encodePatch(computePatch("", "Wrong.")),
		};
		const nodesById = indexNodes([
			...TREE.values(),
			cutOff,
			node("on-cut-off", "cut-off", "", ""),
		]);
		const place = (draft: Partial<DraftRecord>, headNodeId = "head") =>
			placeDraft({
				draft: { markdown: "", updatedAt: 1, ...draft },
				headNodeId,
				nodesById,
			});
		const kept = (nodeId: string) => ({
			kind: "resume",
			nodeId,
			baseKnown: false,
		});
		for (const markdown of ["", "Wrong.", "Mine."]) {
			for (const base of ["cut-off", "on-cut-off"]) {
				const draft = {
					markdown,
					baseNodeIds: [base, "root"],
					serverHeadNodeIds: [base],
				};
				expect(place(draft)).toEqual(kept("head"));
				expect(place(draft, "on-cut-off")).toEqual(kept("on-cut-off"));
				expect(
					place({ ...draft, projectionKind: "pointer", pointerNodeId: base }),
				).toEqual(kept("head"));
			}
		}
	});

	it("does not call a formatting-only difference a conflict", () => {
		const nodesById = indexNodes([
			node("list", null, "", "* One\n* Two\n"),
			node("later", "list", "* One\n* Two\n", "* One\n* Two\n* Three\n"),
		]);
		expect(
			placeDraft({
				draft: {
					markdown: "- One\n- Two\n",
					updatedAt: 1,
					baseNodeIds: ["list"],
					serverHeadNodeIds: ["list"],
				},
				headNodeId: "later",
				nodesById,
			}),
		).toEqual({ kind: "landed", superseded: false });
	});

	it("continues on the newest ancestor the server took", () => {
		expect(
			place(
				{
					markdown: "One. Two. More.",
					baseNodeIds: ["never-landed", "mine", "root"],
					serverHeadNodeIds: ["root", "mine", "never-landed"],
				},
				"mine",
			),
		).toEqual({ kind: "resume", nodeId: "mine", baseKnown: true });
	});

	it("treats text the head was built on as landed", () => {
		expect(
			place({
				markdown: "One. Two.",
				baseNodeIds: ["root"],
				serverHeadNodeIds: ["root"],
			}),
		).toEqual({ kind: "landed", superseded: false });
	});

	it("keeps a deliberate return to an ancestor's text", () => {
		expect(
			place({
				markdown: "One.",
				baseNodeIds: ["head"],
				serverHeadNodeIds: ["head"],
			}),
		).toEqual({ kind: "resume", nodeId: "head", baseKnown: true });
	});

	it("reports a commit that landed beside the head", () => {
		expect(
			place({
				markdown: "One. Other.",
				projectionKind: "commit",
				baseNodeIds: ["sibling", "root"],
				serverHeadNodeIds: ["root", "sibling"],
			}),
		).toEqual({ kind: "landed", superseded: true, nodeId: "sibling" });
	});

	it("keeps an old-format draft, unless the document already grew from it", () => {
		expect(place({ markdown: "Never sent." })).toEqual({
			kind: "resume",
			nodeId: "head",
			baseKnown: false,
		});
		expect(place({ markdown: "One. Two." })).toEqual({
			kind: "landed",
			superseded: false,
		});
	});

	it("keeps a draft whose base is not in the loaded history", () => {
		expect(
			place({
				markdown: "One. Mine.",
				baseNodeIds: ["pruned"],
				serverHeadNodeIds: ["pruned"],
			}),
		).toEqual({ kind: "resume", nodeId: "head", baseKnown: false });
	});

	it("drops a pointer move only when another writer moved the head since", () => {
		const undo = {
			markdown: "One.",
			projectionKind: "pointer" as const,
			pointerNodeId: "root",
			baseNodeIds: ["root"],
		};
		expect(place({ ...undo, serverHeadNodeIds: ["head"] })).toEqual({
			kind: "replay",
			nodeId: "root",
		});
		expect(place({ ...undo, serverHeadNodeIds: ["mine"] })).toEqual({
			kind: "landed",
			superseded: true,
			nodeId: "root",
		});
		expect(place(undo)).toEqual({
			kind: "landed",
			superseded: true,
			nodeId: "root",
		});
	});

	it("branches a draft whose commit landed and was then undone elsewhere", () => {
		const draft = {
			markdown: "One. Two. More.",
			baseNodeIds: ["mine", "root"],
		};
		expect(
			place({ ...draft, serverHeadNodeIds: ["root", "mine"] }, "root"),
		).toEqual({ kind: "branch", nodeId: "mine" });
	});
});
