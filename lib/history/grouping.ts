import { TextSnapshot } from "@/lib/editor/text-snapshot";

import {
	computePatch,
	EMPTY_PATCH,
	encodePatch,
	fitsNodeRow,
	SNAPSHOT_EVERY_N,
} from "./patch";
import { ulid } from "./ulid";

/** ~500ms time-gap coalescing, matching the engines' newGroupDelay (07 §4). */
export const GROUP_DELAY_MS = 500;

/**
 * Longest a single draft may absorb changes before it is cut into a node,
 * matching the autosave maxWait. A writer who never pauses for 500ms otherwise
 * produces no nodes at all: their text lives only in `documents.markdown`, so a
 * head divergence has nothing to turn into a branch and the work is device-only
 * until they stop typing.
 */
export const MAX_GROUP_MS = 5_000;

export type NodeSelection = { anchor: number; head: number } | null;

/** One committed undo-tree node, ready to persist + advance the pointer. */
export type GroupCommit = {
	nodeId: string;
	parentNodeId: string;
	patch: string;
	snapshot?: string;
	selection: NodeSelection;
	/** The full materialized markdown of this node (for the pointer/markdown write). */
	markdown: string;
};

type RecordOptions = {
	/** A structural/semantic boundary: paste, block change, mode switch. */
	structural?: boolean;
};

type ClosedDraft = { text: TextSnapshot; selection: NodeSelection };

/**
 * Model-level grouping engine (blueprint 07 §4). Keystroke-level changes coalesce
 * into one draft node; a node boundary is committed when any of these fire:
 *   1. a >~500ms typing pause (idle),
 *   2. an adjacency break (the edit jumped to a different region),
 *   3. a structural/semantic boundary (paste, block change, mode switch).
 * Selection-only moves never commit a node. One policy for every lens.
 *
 * Time and commits are injected so the engine is deterministic and unit-testable.
 */
export class GroupingController {
	private parentNodeId: string;
	/** Null when the node's text cannot be read: the next node holds its own. */
	private parentMarkdown: string | null;
	private closed: ClosedDraft[] = [];
	/** Null when the draft is still to be stored, whatever its text is. */
	private closedText: string | null;
	/** Null until there is a text to show: an empty text is also a text. */
	private draft: TextSnapshot | null;
	private draftSelection: NodeSelection = null;
	private isDraftHeld = false;
	private lastChangeAt = 0;
	private lastChangeEnd = -1;
	/** When the current draft first diverged from its parent; -1 when clean. */
	private draftStartedAt = -1;
	private depthSinceSnapshot: number;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private commitTimer: ReturnType<typeof setTimeout> | null = null;

	private readonly onCommit: (commit: GroupCommit) => void;
	private readonly onUnchanged: (() => void) | undefined;
	private readonly now: () => number;
	private readonly schedule: boolean;

	constructor(opts: {
		rootNodeId: string;
		rootMarkdown: string | null;
		onCommit: (commit: GroupCommit) => void;
		/** A closed draft whose text turned out to equal the last node's. */
		onUnchanged?: () => void;
		/** Depth below the last snapshot, so cadence survives a reload. */
		depthSinceSnapshot?: number;
		/** Injected clock (defaults to performance.now). */
		now?: () => number;
		/** Whether to arm the idle timer (off in tests; drive via tick()). */
		schedule?: boolean;
	}) {
		this.parentNodeId = opts.rootNodeId;
		this.parentMarkdown = opts.rootMarkdown;
		this.closedText = opts.rootMarkdown;
		this.draft =
			opts.rootMarkdown === null ? null : new TextSnapshot(opts.rootMarkdown);
		this.onCommit = opts.onCommit;
		this.onUnchanged = opts.onUnchanged;
		this.depthSinceSnapshot = opts.depthSinceSnapshot ?? 0;
		this.now = opts.now ?? (() => performance.now());
		this.schedule = opts.schedule ?? true;
	}

	get currentNodeId(): string {
		return this.parentNodeId;
	}

	get currentMarkdown(): string | null {
		return this.parentMarkdown;
	}

	/**
	 * Whether local input exists that no node has captured yet. Callers use this
	 * to avoid re-projecting remote state over text the writer just produced.
	 */
	get hasPendingDraft(): boolean {
		return (
			this.closed.length > 0 || (this.openDraft !== null && !this.isDraftHeld)
		);
	}

	/** Text another device saved past the current node, while nothing changed it. */
	get heldMarkdown(): string | null {
		return this.isDraftHeld && this.draft ? this.draft.toCanonical() : null;
	}

	private get openDraft(): TextSnapshot | null {
		return this.draft?.typed === this.closedText ? null : this.draft;
	}

	/**
	 * Reposition the controller after a navigation/restore (no commit).
	 * `markdown` is null when the node's text cannot be read.
	 */
	setCurrent(
		nodeId: string,
		markdown: string | null,
		depthSinceSnapshot = 0,
	): void {
		this.dispose();
		this.parentNodeId = nodeId;
		this.parentMarkdown = markdown;
		this.closed = [];
		this.closedText = markdown;
		this.draft = markdown === null ? null : new TextSnapshot(markdown);
		this.draftSelection = null;
		this.isDraftHeld = false;
		this.lastChangeAt = 0;
		this.lastChangeEnd = -1;
		this.draftStartedAt = -1;
		this.depthSinceSnapshot = depthSinceSnapshot;
	}

	/**
	 * Show text another device saved past the current node. It is not local input,
	 * so no timer turns it into a node here: that would move the head under the
	 * device still typing it. The next local edit or flush commits it first.
	 * `nodeMarkdown` is null when the node's text cannot be read.
	 */
	hold(nodeId: string, nodeMarkdown: string | null, markdown: string): void {
		this.setCurrent(nodeId, markdown);
		this.parentMarkdown = nodeMarkdown;
		this.closedText = nodeMarkdown;
		this.isDraftHeld = true;
	}

	/** Feed a change from any lens. */
	record(
		change: string | TextSnapshot,
		selection: NodeSelection,
		opts: RecordOptions = {},
	): void {
		const text = typeof change === "string" ? new TextSnapshot(change) : change;
		// Selection-only move: update the pending caret, never commit (07 §4.4).
		if (text.typed === this.draft?.typed) {
			this.draftSelection = selection;
			return;
		}

		const now = this.now();
		const incremental = computePatch(this.draft?.typed ?? "", text.typed);
		const gap = this.lastChangeAt > 0 ? now - this.lastChangeAt : 0;
		const adjacencyBreak =
			this.lastChangeEnd >= 0 &&
			this.openDraft !== null &&
			Math.abs(incremental.from - this.lastChangeEnd) > 1;

		const draftAge = this.draftStartedAt >= 0 ? now - this.draftStartedAt : 0;
		const boundaryBefore =
			this.isDraftHeld ||
			gap > GROUP_DELAY_MS ||
			adjacencyBreak ||
			draftAge > MAX_GROUP_MS ||
			Boolean(opts.structural);

		if (boundaryBefore) this.closeDraft();

		if (this.openDraft === null) this.draftStartedAt = now;
		this.draft = text;
		this.draftSelection = selection;
		this.lastChangeAt = now;
		this.lastChangeEnd = incremental.from + incremental.insert.length;

		if (opts.structural) {
			// A structural edit is its own node — commit immediately.
			this.flush();
		} else if (this.schedule) {
			this.armIdle();
		}
	}

	/** Commit everything pending now, whatever it costs to serialize. */
	tick(): void {
		this.closeDraft();
		this.cancelCommit();
		while (this.closed.length > 0) this.commitNextClosed();
	}

	/** Force-commit any pending draft (mode switch, blur, before navigate/persist). */
	flush(): void {
		this.cancelIdle();
		this.tick();
	}

	/**
	 * A node with the head's text, for a change that rides on the node rather
	 * than the text (writing state). False while a draft is pending: flush first.
	 */
	commitUnchanged(selection: NodeSelection = null): boolean {
		if (this.hasPendingDraft || this.isDraftHeld) return false;
		if (this.parentMarkdown === null) return false;
		this.cancelIdle();
		this.commitNode(this.parentMarkdown, selection);
		return true;
	}

	commitAs(nodeId: string, markdown: string): void {
		this.flush();
		if (markdown === this.parentMarkdown) return;
		this.closedText = markdown;
		this.draft = new TextSnapshot(markdown);
		this.commitNode(markdown, null, nodeId);
	}

	private closeDraft(): void {
		this.cancelIdle();
		this.isDraftHeld = false;
		const text = this.openDraft;
		if (text === null) return;
		this.closed.push({ text, selection: this.draftSelection });
		this.closedText = text.typed;
		this.lastChangeEnd = -1;
		this.draftStartedAt = -1;
		if (this.schedule && !text.isSerialized) this.armCommit();
		else this.tick();
	}

	private commitNextClosed(): void {
		const next = this.closed.shift();
		if (!next) return;
		const markdown = next.text.toCanonical();
		if (markdown === this.parentMarkdown) {
			this.onUnchanged?.();
			return;
		}
		this.commitNode(markdown, next.selection);
	}

	private commitNode(
		markdown: string,
		selection: NodeSelection,
		nodeId: string = ulid(),
	): void {
		const parent = this.parentMarkdown;
		const patch =
			parent === null
				? EMPTY_PATCH
				: encodePatch(computePatch(parent, markdown));
		this.depthSinceSnapshot += 1;
		const takeSnapshot =
			parent === null ||
			(this.depthSinceSnapshot >= SNAPSHOT_EVERY_N &&
				fitsNodeRow(patch, markdown));
		const snapshot = takeSnapshot ? markdown : undefined;
		if (takeSnapshot) this.depthSinceSnapshot = 0;

		const commit: GroupCommit = {
			nodeId,
			parentNodeId: this.parentNodeId,
			patch,
			snapshot,
			selection,
			markdown,
		};

		this.parentNodeId = commit.nodeId;
		this.parentMarkdown = markdown;
		this.onCommit(commit);
	}

	private armCommit(): void {
		if (this.commitTimer !== null) return;
		this.commitTimer = setTimeout(() => {
			this.commitTimer = null;
			const next = this.closed[0];
			if (!next) return;
			if (next.text.isSerialized) this.commitNextClosed();
			else next.text.toCanonical();
			if (this.closed.length > 0) this.armCommit();
		}, 0);
	}

	private cancelCommit(): void {
		if (this.commitTimer === null) return;
		clearTimeout(this.commitTimer);
		this.commitTimer = null;
	}

	private armIdle(): void {
		this.cancelIdle();
		this.idleTimer = setTimeout(() => {
			this.idleTimer = null;
			this.closeDraft();
		}, GROUP_DELAY_MS);
	}

	private cancelIdle(): void {
		if (this.idleTimer !== null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}

	dispose(): void {
		this.cancelIdle();
		this.cancelCommit();
	}
}
