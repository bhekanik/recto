import { describe, expect, it } from "vitest";

import { MAX_MARKDOWN_LENGTH } from "@/convex/documents";
import { materialize as materializeOnServer } from "@/convex/history";
import { type GroupCommit, GroupingController } from "./grouping";
import {
	ancestorChain,
	type DocNode,
	depthOf,
	flattenTree,
	indexNodes,
	materialize,
	readText,
	unionMerge,
} from "./materialize";
import {
	applyPatch,
	computePatch,
	encodePatch,
	MAX_NODE_ROW_BYTES,
	SNAPSHOT_EVERY_N,
} from "./patch";
import { computePrunable } from "./retention";

describe("patch codec (blueprint 03 §4.2)", () => {
	it("round-trips applyPatch(parent, computePatch(parent, next)) === next", () => {
		const cases: [string, string][] = [
			["", "hello"],
			["hello world", "hello brave world"],
			["# Title\n\nBody.\n", "# Title\n\nBody edited.\n"],
			["abcdef", "abXYZef"],
			["keep this", "keep"],
		];
		for (const [parent, next] of cases) {
			expect(applyPatch(parent, encodePatch(computePatch(parent, next)))).toBe(
				next,
			);
		}
	});
});

describe("materialize (G2 — nearest-snapshot replay)", () => {
	const nodes: DocNode[] = [
		{ nodeId: "root", parentNodeId: null, patch: "", snapshot: "A" },
		{
			nodeId: "n1",
			parentNodeId: "root",
			patch: encodePatch(computePatch("A", "AB")),
		},
		{
			nodeId: "n2",
			parentNodeId: "n1",
			patch: encodePatch(computePatch("AB", "ABC")),
			snapshot: "ABC",
		},
		{
			nodeId: "n3",
			parentNodeId: "n2",
			patch: encodePatch(computePatch("ABC", "ABCD")),
		},
	];
	const byId = indexNodes(nodes);

	it("replays from root snapshot", () => {
		expect(materialize("n1", byId)).toBe("AB");
	});

	it("replays across a mid-branch snapshot boundary", () => {
		expect(materialize("n3", byId)).toBe("ABCD");
	});

	it("returns a snapshot node's snapshot directly", () => {
		expect(materialize("n2", byId)).toBe("ABC");
	});
});

describe("readText", () => {
	const node = (
		nodeId: string,
		parentNodeId: string | null,
		insert: string,
		snapshot?: string,
	): DocNode => ({
		nodeId,
		parentNodeId,
		patch: encodePatch({ from: 0, to: 0, insert }),
		snapshot,
	});
	const byId = indexNodes([
		node("root", null, "", "A"),
		node("child", "root", "B"),
		node("stored-whole", "deleted", "C", "CD"),
		node("on-stored-whole", "stored-whole", "E"),
		node("cut-off", "deleted", "F"),
		node("on-cut-off", "cut-off", "G"),
	]);

	it.each([
		["child", "BA"],
		["stored-whole", "CD"],
		["on-stored-whole", "ECD"],
	])("reads %s as %j", (nodeId, text) => {
		expect(readText(nodeId, byId)).toBe(text);
	});

	it.each([
		"cut-off",
		"on-cut-off",
		"unknown",
	])("reads no text for %s instead of a wrong one", (nodeId) => {
		expect(readText(nodeId, byId)).toBeNull();
		expect(() => materialize(nodeId, byId)).toThrow();
	});

	it("stops at a node that it already passed", () => {
		const loops = [
			node("self", "self", "S"),
			node("self-whole", "self-whole", "S", "Whole"),
			node("a", "b", "A"),
			node("b", "a", "B"),
			node("on-b", "b", "C"),
		];
		const looped = new Map(indexNodes(loops));
		let reads = 0;
		const get = looped.get.bind(looped);
		looped.get = (nodeId) => {
			if (++reads > 100) throw new Error("endless walk");
			return get(nodeId);
		};
		for (const nodeId of ["self", "a", "on-b"]) {
			expect(readText(nodeId, looped)).toBeNull();
			expect(() => materializeOnServer(nodeId, loops)).toThrow(/ancestor/);
		}
		expect(readText("self-whole", looped)).toBe("Whole");
		expect([...ancestorChain("self-whole", looped)]).toEqual(["self-whole"]);
		expect([...ancestorChain("on-b", looped)]).toEqual(["on-b", "b", "a"]);
		expect(depthOf("self-whole", looped)).toBe(0);
		expect(depthOf("on-b", looped)).toBe(2);
	});
});

describe("flattenTree", () => {
	it("keeps the oldest child in its parent's column and finishes each branch before the next", () => {
		const node = (nodeId: string, parentNodeId: string | null, at: number) => ({
			nodeId,
			parentNodeId,
			patch: "",
			createdAt: at,
		});
		const rows = flattenTree([
			node("third", "root", 6),
			node("second-child", "second", 5),
			node("second", "root", 3),
			node("first-child", "first", 4),
			node("first", "root", 2),
			node("root", null, 1),
		]);
		expect(rows.map(({ node, depth }) => [node.nodeId, depth])).toEqual([
			["root", 0],
			["first", 0],
			["first-child", 0],
			["second", 1],
			["second-child", 1],
			["third", 1],
		]);
	});
});

it("flattenTree lists a node whose parent is gone as a root of its own, with its branch", () => {
	const node = (nodeId: string, parentNodeId: string | null, at: number) => ({
		nodeId,
		parentNodeId,
		patch: "",
		createdAt: at,
	});
	const rows = flattenTree([
		node("on-lost", "lost", 5),
		node("lost", "deleted", 4),
		node("lost-too", "deleted", 6),
		node("edit", "root", 2),
		node("branch", "root", 3),
		node("root", null, 1),
	]);
	expect(rows.map(({ node, depth }) => [node.nodeId, depth])).toEqual([
		["root", 0],
		["edit", 0],
		["branch", 1],
		["lost", 0],
		["on-lost", 0],
		["lost-too", 0],
	]);
});

describe("unionMerge (G1 — conflict-free node-set union)", () => {
	it("unions two divergent offline branches with no conflict", () => {
		const base: DocNode[] = [
			{ nodeId: "root", parentNodeId: null, patch: "", snapshot: "" },
			{ nodeId: "n2", parentNodeId: "root", patch: "{}" },
		];
		const deviceA: DocNode[] = [
			...base,
			{ nodeId: "a3", parentNodeId: "n2", patch: "{}" },
			{ nodeId: "a4", parentNodeId: "a3", patch: "{}" },
		];
		const deviceB: DocNode[] = [
			...base,
			{ nodeId: "b3", parentNodeId: "n2", patch: "{}" },
		];
		const merged = unionMerge(deviceA, deviceB);
		const ids = new Set(merged.map((n) => n.nodeId));
		expect(ids).toEqual(new Set(["root", "n2", "a3", "a4", "b3"]));
		// n2 now has two children — the branch was preserved, nothing dropped.
		expect(merged.filter((n) => n.parentNodeId === "n2").length).toBe(2);
	});

	it("keeps the text that the server stored with a node, in either order", () => {
		const sent: DocNode = {
			nodeId: "refused",
			parentNodeId: "deleted",
			patch: encodePatch(computePatch("Old.\n", "Old. Mine.\n")),
		};
		const stored: DocNode = { ...sent, snapshot: "Old. Mine.\n" };
		expect(unionMerge([stored], [sent])).toEqual([stored]);
		expect(unionMerge([sent], [stored])).toEqual([stored]);
	});

	it("keeps the server's copy when the local one adds no text", () => {
		const server: DocNode = {
			nodeId: "autosave-2000",
			parentNodeId: "head-a",
			patch: encodePatch(computePatch("", "Theirs.")),
			origin: "device",
		};
		const local = { ...server, parentNodeId: "head-b", origin: "server" };
		expect(unionMerge([server], [local])).toEqual([server]);
	});
});

/** A controllable clock + commit sink for deterministic grouping tests. */
function makeController(rootMarkdown = "") {
	const commits: { markdown: string; snapshot?: string }[] = [];
	let t = 1000;
	const controller = new GroupingController({
		rootNodeId: "root",
		rootMarkdown,
		schedule: false,
		now: () => t,
		onCommit: (c) =>
			commits.push({ markdown: c.markdown, snapshot: c.snapshot }),
	});
	return {
		controller,
		commits,
		at(time: number) {
			t = time;
			return controller;
		},
	};
}

describe("grouping (G4 — boundary heuristics)", () => {
	it("coalesces a typing burst into one node", () => {
		const { controller, commits, at } = makeController("");
		at(1000).record("h", null);
		at(1010).record("he", null);
		at(1020).record("hel", null);
		controller.flush();
		expect(commits).toHaveLength(1);
		expect(commits[0]?.markdown).toBe("hel");
	});

	it("commits a boundary on a >500ms typing pause", () => {
		const { controller, commits, at } = makeController("");
		at(1000).record("a", null);
		at(1010).record("ab", null);
		at(1700).record("abc", null); // 690ms gap → boundary commits "ab" first
		controller.flush();
		expect(commits.map((c) => c.markdown)).toEqual(["ab", "abc"]);
	});

	it("commits a boundary on an adjacency break (caret jump)", () => {
		const { controller, commits, at } = makeController("");
		at(1000).record("hello", null);
		at(1010).record("hello world", null); // appended at end
		at(1020).record("Xhello world", null); // inserted at start → adjacency break
		controller.flush();
		expect(commits.map((c) => c.markdown)).toEqual([
			"hello world",
			"Xhello world",
		]);
	});

	it("commits a structural change immediately as its own node", () => {
		const { commits, at } = makeController("text");
		at(1000).record("text pasted block", null, { structural: true });
		expect(commits.map((c) => c.markdown)).toEqual(["text pasted block"]);
	});

	it("never records a held draft's node again with its old text", () => {
		const { controller, commits } = makeController("text");
		controller.hold("root", "text", "text from another device");
		expect(controller.commitUnchanged()).toBe(false);
		expect(commits).toEqual([]);
		controller.flush();
		expect(controller.commitUnchanged()).toBe(true);
		expect(commits.map((c) => c.markdown)).toEqual([
			"text from another device",
			"text from another device",
		]);
	});

	it.each([
		["a short text", "Text.\n"],
		["390 KB of short lines", "a\n".repeat(195_000)],
		["900 KB", "a".repeat(900_000)],
		["no text", ""],
	])("stores the whole text on a parent whose text is unknown: %s", (_name, text) => {
		const commits: GroupCommit[] = [];
		const make = () =>
			new GroupingController({
				rootNodeId: "cut-off",
				rootMarkdown: null,
				schedule: false,
				onCommit: (commit) => commits.push(commit),
			});
		const held = make();
		held.hold("cut-off", null, text);
		expect(held.hasPendingDraft).toBe(false);
		expect(held.commitUnchanged()).toBe(false);
		held.flush();
		make().commitAs("saved", text);
		const typed = make();
		typed.record(`${text}More.\n`, null);
		typed.flush();

		const empty = encodePatch({ from: 0, to: 0, insert: "" });
		expect(commits.map(({ patch }) => patch)).toEqual([empty, empty, empty]);
		expect(commits.map(({ snapshot }) => snapshot === text)).toEqual([
			true,
			true,
			false,
		]);
		expect(commits[2]?.snapshot === `${text}More.\n`).toBe(true);
	});

	it("never commits a node for a selection-only move", () => {
		const { controller, commits, at } = makeController("hello");
		at(1000).record("hello", { anchor: 0, head: 0 });
		at(1010).record("hello", { anchor: 2, head: 4 });
		controller.flush();
		expect(commits).toHaveLength(0);
	});
});

describe("snapshot cadence", () => {
	it("uses the server's row limit", () => {
		expect(MAX_NODE_ROW_BYTES).toBe(MAX_MARKDOWN_LENGTH);
	});

	it("leaves the snapshot to a later node when the patch and snapshot exceed the row limit", () => {
		const commits: { patch: string; snapshot?: string; markdown: string }[] =
			[];
		const controller = new GroupingController({
			rootNodeId: "root",
			rootMarkdown: "Start.\n",
			depthSinceSnapshot: SNAPSHOT_EVERY_N - 1,
			schedule: false,
			onCommit: (commit) => commits.push(commit),
		});
		const pasted = `Start.\n${"漢".repeat(200_000)}\n`;
		controller.record(pasted, null, { structural: true });
		controller.record(`${pasted}End.\n`, null, { structural: true });

		expect(commits).toHaveLength(2);
		expect(commits[0]?.snapshot).toBeUndefined();
		expect(applyPatch("Start.\n", commits[0]?.patch ?? "")).toBe(pasted);
		expect(commits[1]?.snapshot).toBe(`${pasted}End.\n`);
	});

	it("stores a full snapshot every Nth node along a branch", () => {
		const commits: { snapshot?: string }[] = [];
		let t = 1000;
		const controller = new GroupingController({
			rootNodeId: "root",
			rootMarkdown: "",
			schedule: false,
			now: () => t,
			onCommit: (c) => commits.push({ snapshot: c.snapshot }),
		});
		// 60 separated edits → 60 nodes; snapshots every 50.
		for (let i = 1; i <= 60; i++) {
			t = 1000 + i * 1000; // each >500ms apart → its own node
			controller.record("x".repeat(i), null);
		}
		controller.flush();
		const snapshotCount = commits.filter((c) => c.snapshot != null).length;
		expect(commits.length).toBeGreaterThanOrEqual(60);
		expect(snapshotCount).toBeGreaterThanOrEqual(1);
	});
});

describe("retention keep-set (blueprint 07 §8)", () => {
	const now = 10_000_000;
	const day = 24 * 60 * 60 * 1000;
	const nodes: DocNode[] = [
		{
			nodeId: "root",
			parentNodeId: null,
			patch: "",
			snapshot: "",
			createdAt: now - 100 * day,
		},
		{
			nodeId: "spine1",
			parentNodeId: "root",
			patch: "{}",
			createdAt: now - 90 * day,
		},
		{
			nodeId: "head",
			parentNodeId: "spine1",
			patch: "{}",
			createdAt: now - 80 * day,
		},
		{
			nodeId: "tagged",
			parentNodeId: "root",
			patch: "{}",
			createdAt: now - 95 * day,
		},
		{
			nodeId: "abandoned",
			parentNodeId: "root",
			patch: "{}",
			createdAt: now - 95 * day,
		},
		{
			nodeId: "recent",
			parentNodeId: "root",
			patch: "{}",
			createdAt: now - 1 * day,
		},
	];

	it("prunes only deep abandoned old branches; keeps spine, tagged, recent", () => {
		const prunable = computePrunable(nodes, "head", ["tagged"], now);
		expect(prunable).toEqual(new Set(["abandoned"]));
	});

	it("keeps everything when within the recency window", () => {
		const recentNodes = nodes.map((n) => ({ ...n, createdAt: now - 1000 }));
		const prunable = computePrunable(recentNodes, "head", [], now);
		expect(prunable.size).toBe(0);
	});
	it("commits a node that keeps the text, for writing state, only with no draft pending", () => {
		const commits: { patch: string; markdown: string }[] = [];
		const controller = new GroupingController({
			rootNodeId: "root",
			rootMarkdown: "Keep.",
			onCommit: (commit) => commits.push(commit),
			schedule: false,
		});
		expect(controller.commitUnchanged()).toBe(true);
		expect(commits[0]?.markdown).toBe("Keep.");
		expect(JSON.parse(commits[0]?.patch ?? "{}")).toEqual({
			from: 5,
			to: 5,
			insert: "",
		});
		controller.record("Keep it.", null);
		expect(controller.commitUnchanged()).toBe(false);
	});
});
