import { ConvexError } from "convex/values";

import type { NodeSelection } from "@/lib/history/grouping";
import {
	computePatch,
	encodePatch,
	fitsNodeRow,
	SNAPSHOT_EVERY_N,
} from "@/lib/history/patch";
import { ulid } from "@/lib/history/ulid";
import type { SuggestionBase } from "@/lib/sync/draft-buffer";
import { classifyRefusal, type Refusal } from "@/lib/sync/refusal";

export type SuggestionNode = {
	nodeId: string;
	parentNodeId: string;
	patch: string;
	snapshot?: string;
	selection: NodeSelection;
	createdAt: number;
};

export type SuggestionSaveState = {
	isPending: boolean;
	failure: Refusal | null;
};

export const SUGGESTIONS_SAVED: SuggestionSaveState = {
	isPending: false,
	failure: null,
};

export class SuggestionSaver {
	private parentNodeId: string;
	private parentMarkdown: string;
	private branchMarkdown: string;
	private startedFrom: string;
	private wanted: { markdown: string; selection: NodeSelection } | null = null;
	private unanswered: { node: SuggestionNode; markdown: string }[] = [];
	private isSending = false;
	private isHeld = false;
	private failure: Refusal | null = null;
	private nodesSinceSnapshot = 0;
	private readonly send: (node: SuggestionNode) => Promise<{ nodeId: string }>;
	private readonly onChange: (state: SuggestionSaveState) => void;

	constructor(opts: {
		parentNodeId: string;
		parentMarkdown: string;
		branchMarkdown: string;
		startedFrom?: string;
		send: (node: SuggestionNode) => Promise<{ nodeId: string }>;
		onChange: (state: SuggestionSaveState) => void;
	}) {
		this.parentNodeId = opts.parentNodeId;
		this.parentMarkdown = opts.parentMarkdown;
		this.branchMarkdown = opts.branchMarkdown;
		this.startedFrom = opts.startedFrom ?? opts.branchMarkdown;
		this.send = opts.send;
		this.onChange = opts.onChange;
	}

	get hasUnsavedText(): boolean {
		return this.isSending || this.textToSend !== null;
	}

	/** A save with no answer may be on the server, so it is always followed up. */
	private get textToSend() {
		const isSaved =
			this.wanted?.markdown === this.branchMarkdown &&
			this.unanswered.length === 0;
		return isSaved ? null : this.wanted;
	}

	get base(): SuggestionBase {
		return {
			nodeId: this.parentNodeId,
			markdown: this.parentMarkdown,
			startedFrom:
				this.startedFrom === this.parentMarkdown ? undefined : this.startedFrom,
			sent: this.unanswered.length
				? this.unanswered.map(({ node: { nodeId, patch } }) => ({
						nodeId,
						patch,
					}))
				: undefined,
		};
	}

	save(markdown: string, selection: NodeSelection): void {
		this.wanted = { markdown, selection };
		void this.sendWanted();
	}

	/** Only the text at the end of `change` is sent. */
	saveOnce(change: () => void): void {
		this.isHeld = true;
		try {
			change();
		} finally {
			this.isHeld = false;
			void this.sendWanted();
		}
	}

	retry(): void {
		this.clearFailure();
		void this.sendWanted();
	}

	clearFailure(): void {
		if (!this.failure) return;
		this.failure = null;
		this.onChange({ isPending: this.hasUnsavedText, failure: null });
	}

	private async sendWanted(): Promise<void> {
		if (this.isSending || this.isHeld) return;
		this.isSending = true;
		for (let next = this.textToSend; next; next = this.textToSend) {
			this.onChange({ isPending: true, failure: this.failure });
			const { markdown, selection } = next;
			const earlier = this.unanswered;
			const last = earlier.at(-1);
			const isRepeat = last?.markdown === markdown;
			const node = isRepeat ? last.node : this.nextNode(markdown, selection);
			if (!isRepeat) this.unanswered = [...earlier, { node, markdown }];
			try {
				await this.send(node);
			} catch (error) {
				if (error instanceof ConvexError) this.unanswered = earlier;
				if (this.wanted?.markdown !== markdown) continue;
				this.isSending = false;
				this.failure = classifyRefusal(error);
				this.onChange({ isPending: true, failure: this.failure });
				return;
			}
			this.unanswered = [];
			this.parentNodeId = node.nodeId;
			this.parentMarkdown = markdown;
			this.branchMarkdown = markdown;
			this.startedFrom = markdown;
			this.nodesSinceSnapshot = node.snapshot ? 0 : this.nodesSinceSnapshot + 1;
			this.failure = null;
		}
		this.isSending = false;
		this.failure = null;
		this.onChange(SUGGESTIONS_SAVED);
	}

	private nextNode(markdown: string, selection: NodeSelection): SuggestionNode {
		const patch = encodePatch(computePatch(this.parentMarkdown, markdown));
		const isSnapshotDue =
			this.nodesSinceSnapshot + 1 >= SNAPSHOT_EVERY_N &&
			fitsNodeRow(patch, markdown);
		return {
			nodeId: ulid(),
			parentNodeId: this.parentNodeId,
			patch,
			snapshot: isSnapshotDue ? markdown : undefined,
			selection,
			createdAt: Date.now(),
		};
	}
}
