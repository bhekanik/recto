import { afterEach, describe, expect, it, vi } from "vitest";

import { TextSnapshot } from "@/lib/editor/text-snapshot";
import { computePatch, encodePatch } from "@/lib/history/patch";
import type { RecoverableDraft, SuggestionBase } from "@/lib/sync/draft-buffer";
import { createMemoryStorage } from "@/lib/sync/memory-storage";
import {
	openSuggestions,
	recoverSuggestions,
	SuggestionBackup,
	suggestionScope,
} from "./suggestion-drafts";

const SERVER = {
	markdown: "The harbour was still.\n\nThe boats stayed in.\n",
	baseNodeId: "server",
	baseMarkdown: "The harbour was still.\n\nThe boats stayed in.\n",
};
const OLDER = "The harbour was quiet.\n\nThe boats stayed in.\n";

function draft(
	projectionId: string,
	markdown: string,
	base = OLDER,
	rest: Partial<SuggestionBase> = {},
) {
	return {
		projectionId,
		markdown,
		updatedAt: 1,
		suggestedOn: { nodeId: "older", markdown: base, ...rest },
	};
}

it("adds unsent words to newer text from the server", () => {
	const unsent = draft("mine", OLDER.replace("boats", "ships"));
	expect(openSuggestions(SERVER, [unsent])).toEqual({
		...SERVER,
		startedFrom: SERVER.markdown,
		unsentMarkdown: SERVER.markdown.replace("boats", "ships"),
		coversSavedText: false,
		takenIds: ["mine"],
	});
});

it("keeps unsent words that conflict on their own base, so the owner sees the conflict", () => {
	const unsent = draft("mine", OLDER.replace("quiet", "silent"));
	expect(openSuggestions(SERVER, [unsent])).toMatchObject({
		markdown: SERVER.markdown,
		baseNodeId: "older",
		baseMarkdown: OLDER,
		unsentMarkdown: OLDER.replace("quiet", "silent"),
		coversSavedText: true,
	});
});

it("leaves an older draft on the device when newer unsent words replaced the same passage", () => {
	const newest = draft(
		"newest",
		SERVER.markdown.replace("in.", "home."),
		SERVER.markdown,
	);
	const older = draft("older", OLDER.replace("in.", "out."));
	expect(openSuggestions(SERVER, [newest, older])).toMatchObject({
		unsentMarkdown: SERVER.markdown.replace("in.", "home."),
		takenIds: ["newest"],
	});
});

it("keeps an undo of words whose save was not answered, also when the owner wrote on", () => {
	const suggested = OLDER.replace("quiet", "still");
	const sent = [suggested, OLDER].map((text, index) => ({
		nodeId: ["sent", "undo"][index] ?? "",
		patch: encodePatch(computePatch(OLDER, text)),
	}));
	const undone = draft("undo", OLDER, OLDER, { sent });
	for (const boats of ["boats", "ships"]) {
		const server = {
			markdown: suggested.replace("boats", boats),
			headNodeId: "sent",
			baseNodeId: "server",
			baseMarkdown: OLDER.replace("boats", boats),
		};
		expect(openSuggestions(server, [undone])).toMatchObject({
			baseNodeId: "server",
			unsentMarkdown: OLDER.replace("boats", boats),
			coversSavedText: false,
		});
	}
});

it("measures unsent words from the suggestion they were written on, not from the owner's text", () => {
	const server = {
		markdown: "Uno.\n\n2.\n",
		headNodeId: "suggested",
		baseNodeId: "server",
		baseMarkdown: "One.\n\n2.\n",
	};
	for (const text of [server.baseMarkdown, "Uno!\n\n2.\n"]) {
		const unsent = draft("mine", text, server.baseMarkdown, {
			startedFrom: server.markdown,
		});
		expect(openSuggestions(server, [unsent])).toMatchObject({
			unsentMarkdown: text,
			coversSavedText: false,
		});
	}
});

it("suggests none of the owner's words when a conflict sends the text back to its own base", () => {
	const server = {
		...SERVER,
		markdown: SERVER.markdown.replace("boats", "ships"),
	};
	const words = OLDER.replace("quiet", "silent");
	const opened = openSuggestions(server, [draft("mine", words)]);
	expect(opened).toMatchObject({ baseMarkdown: OLDER, unsentMarkdown: words });

	const again = draft("mine", words, OLDER, {
		startedFrom: opened.startedFrom,
	});
	expect(openSuggestions(server, [again])).toEqual(opened);
});

describe("with a full browser store", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("brings back the text of a closed tab beside the text of this one", async () => {
		const storage = createMemoryStorage();
		vi.stubGlobal("localStorage", storage);
		vi.stubGlobal("navigator", {
			locks: {
				request: async (
					name: string,
					_: unknown,
					use: (lock: { name: string }) => unknown,
				) => use({ name }),
			},
		});
		const scope = suggestionScope("ada", "full");
		const inClosedTab = draft("closed", OLDER.replace("in.", "home."));
		storage.setItem(
			`recto:draft:${scope}:closed-tab`,
			JSON.stringify(inClosedTab),
		);
		storage.setItem = () => {
			throw new DOMException("full", "QuotaExceededError");
		};
		new SuggestionBackup(scope, []).keep(
			new TextSnapshot(OLDER.replace("quiet", "silent")),
			{ nodeId: "older", markdown: OLDER },
		);

		const drafts = await new Promise<RecoverableDraft[]>((resolve) => {
			recoverSuggestions(scope, resolve);
		});
		const opened = openSuggestions(
			{ markdown: OLDER, baseNodeId: "older", baseMarkdown: OLDER },
			drafts,
		);
		expect(opened.unsentMarkdown).toBe(
			OLDER.replace("quiet", "silent").replace("in.", "home."),
		);
		expect(opened.takenIds).toContain("closed");
		new SuggestionBackup(scope, opened.takenIds).clear();
	});
});
