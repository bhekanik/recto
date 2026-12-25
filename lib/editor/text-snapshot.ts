import type { EditorHandle } from "./handle";

export class TextSnapshot {
	private canonical: string | null;

	constructor(
		readonly typed: string,
		private readonly serialize: ((typed: string) => string) | null = null,
	) {
		this.canonical = serialize === null ? typed : null;
	}

	get isSerialized(): boolean {
		return this.canonical !== null;
	}

	toCanonical(): string {
		this.canonical ??= this.serialize?.(this.typed) ?? this.typed;
		return this.canonical;
	}
}

export function snapshotText(handle: EditorHandle): TextSnapshot {
	return (
		handle.getTextSnapshot?.() ??
		new TextSnapshot(handle.getCanonicalMarkdown())
	);
}
