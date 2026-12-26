import type { NodeSelection } from "@/lib/history/grouping";
import {
	computePatch,
	encodePatch,
	fitsNodeRow,
	SNAPSHOT_EVERY_N,
} from "@/lib/history/patch";
import { ulid } from "@/lib/history/ulid";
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
	private savedNodeId: string;
	private savedMarkdown: string;
	private wanted: { markdown: string; selection: NodeSelection } | null = null;
	private isSending = false;
	private failure: Refusal | null = null;
	private nodesSinceSnapshot = 0;
	private readonly send: (node: SuggestionNode) => Promise<{ nodeId: string }>;
	private readonly onChange: (state: SuggestionSaveState) => void;

	constructor(opts: {
		savedNodeId: string;
		savedMarkdown: string;
		send: (node: SuggestionNode) => Promise<{ nodeId: string }>;
		onChange: (state: SuggestionSaveState) => void;
	}) {
		this.savedNodeId = opts.savedNodeId;
		this.savedMarkdown = opts.savedMarkdown;
		this.send = opts.send;
		this.onChange = opts.onChange;
	}

	save(markdown: string, selection: NodeSelection): void {
		this.wanted = { markdown, selection };
		void this.sendWanted();
	}

	retry(): void {
		this.failure = null;
		void this.sendWanted();
	}

	private async sendWanted(): Promise<void> {
		if (this.isSending) return;
		this.isSending = true;
		while (this.wanted && this.wanted.markdown !== this.savedMarkdown) {
			this.onChange({ isPending: true, failure: this.failure });
			const { markdown, selection } = this.wanted;
			const node = this.nextNode(markdown, selection);
			try {
				await this.send(node);
			} catch (error) {
				this.isSending = false;
				this.failure = classifyRefusal(error);
				this.onChange({ isPending: true, failure: this.failure });
				return;
			}
			this.savedNodeId = node.nodeId;
			this.savedMarkdown = markdown;
			this.nodesSinceSnapshot = node.snapshot ? 0 : this.nodesSinceSnapshot + 1;
			this.failure = null;
		}
		this.isSending = false;
		this.failure = null;
		this.onChange(SUGGESTIONS_SAVED);
	}

	private nextNode(markdown: string, selection: NodeSelection): SuggestionNode {
		const patch = encodePatch(computePatch(this.savedMarkdown, markdown));
		const isSnapshotDue =
			this.nodesSinceSnapshot + 1 >= SNAPSHOT_EVERY_N &&
			fitsNodeRow(patch, markdown);
		return {
			nodeId: ulid(),
			parentNodeId: this.savedNodeId,
			patch,
			snapshot: isSnapshotDue ? markdown : undefined,
			selection,
			createdAt: Date.now(),
		};
	}
}
