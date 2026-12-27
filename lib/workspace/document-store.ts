import type { Id } from "@/convex/_generated/dataModel";

export class DocumentStore<T> extends Map<Id<"documents">, T> {
	reader(): (documentId: Id<"documents">) => T | null {
		return (documentId) => this.get(documentId) ?? null;
	}
}
